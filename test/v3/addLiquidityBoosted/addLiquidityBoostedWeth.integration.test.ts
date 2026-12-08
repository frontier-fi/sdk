// pnpm test -- v3/addLiquidityBoosted/addLiquidityBoostedWeth.integration.test.ts
//
// Boosted adds where WETH is the underlying of an ERC4626 pool token, paid as
// native ETH. The CompositeLiquidityRouter settles the full `maxAmountsIn` of
// each token before wrapping and refunds the unused part, so for exact-out
// (proportional) adds `value` must cover the slippage-adjusted maximum or the
// call reverts with `InsufficientEth`, even if the pool does not move.
//
// Sepolia has no ERC4626 over the Router's WETH, so the test deploys a minimal
// one, initializes its Vault buffer and creates a 50/50 weighted pool with it.
import { config } from 'dotenv';
config();

import { bufferRouterAbi_V3 } from '@/abi';
import {
    type AddLiquidityBoostedInput,
    type AddLiquidityBoostedQueryOutput,
    AddLiquidityBoostedV3,
    type AddLiquidityBuildCallOutput,
    AddLiquidityKind,
    AddressProvider,
    CHAINS,
    ChainId,
    InitPool,
    InitPoolDataProvider,
    PERMIT2,
    Permit2Helper,
    type PoolStateWithUnderlyings,
    PoolType,
    type PublicWalletClient,
    Slippage,
    TokenType,
} from '@/index';
import {
    http,
    type Abi,
    type Address,
    type Hex,
    type TestActions,
    createTestClient,
    erc20Abi,
    parseEther,
    parseUnits,
    publicActions,
    walletActions,
    zeroAddress,
} from 'viem';
import { ANVIL_NETWORKS, startFork } from '../../anvil/anvil-global-setup';
import {
    mockERC4626Abi,
    mockERC4626Bytecode,
} from '../../lib/contracts/mockERC4626';
import {
    TOKENS,
    approveSpenderOnPermit2,
    approveSpenderOnTokens,
    sendTransactionGetBalances,
    setTokenBalances,
} from '../../lib/utils';
import { doCreatePool } from '../../lib/utils/createPoolHelper';

const chainId = ChainId.SEPOLIA;
const WETH = TOKENS[chainId].WETH;
const USDC = TOKENS[chainId].USDC_AAVE;
const slippage = Slippage.fromPercentage('1');

describe('boosted add liquidity with WETH as ERC4626 underlying', () => {
    let client: PublicWalletClient & TestActions;
    let rpcUrl: string;
    let testAddress: Address;
    let wrappedWeth: Address;
    let poolState: PoolStateWithUnderlyings;
    let mixedPoolState: PoolStateWithUnderlyings;
    let snapshot: Hex;
    const addLiquidityBoosted = new AddLiquidityBoostedV3();

    beforeAll(async () => {
        ({ rpcUrl } = await startFork(ANVIL_NETWORKS[ChainId[chainId]]));
        client = createTestClient({
            mode: 'anvil',
            chain: CHAINS[chainId],
            transport: http(rpcUrl, { timeout: 120_000 }),
        })
            .extend(publicActions)
            .extend(walletActions);
        testAddress = (await client.getAddresses())[0];

        // Anvil's default accounts carry EIP-7702 delegation code on Sepolia,
        // which can forward ETH they receive. Strip it so ETH refunds are
        // observable as balance deltas.
        await client.setCode({ address: testAddress, bytecode: '0x' });

        await setTokenBalances(
            client,
            testAddress,
            [WETH.address, USDC.address],
            [WETH.slot, USDC.slot] as number[],
            [parseEther('100'), parseUnits('1000000', USDC.decimals)],
        );

        // ERC4626 over WETH, seeded with 40 WETH of deposits
        const deployHash = await client.deployContract({
            account: testAddress,
            chain: CHAINS[chainId],
            abi: mockERC4626Abi,
            bytecode: mockERC4626Bytecode,
            args: [WETH.address],
        });
        wrappedWeth = (
            await client.waitForTransactionReceipt({ hash: deployHash })
        ).contractAddress as Address;
        await write(WETH.address, erc20Abi, 'approve', [
            wrappedWeth,
            parseEther('40'),
        ]);
        await write(wrappedWeth, mockERC4626Abi, 'deposit', [
            parseEther('40'),
            testAddress,
        ]);

        const tokens = [WETH.address, USDC.address, wrappedWeth];
        await approveSpenderOnTokens(
            client,
            testAddress,
            tokens,
            PERMIT2[chainId],
        );
        for (const spender of [
            AddressProvider.BufferRouter(chainId),
            AddressProvider.CompositeLiquidityRouter(chainId),
        ]) {
            for (const token of tokens) {
                await approveSpenderOnPermit2(
                    client,
                    testAddress,
                    token,
                    spender,
                );
            }
        }

        await write(
            AddressProvider.BufferRouter(chainId),
            bufferRouterAbi_V3,
            'initializeBuffer',
            [wrappedWeth, parseEther('10'), parseEther('10'), 0n],
        );

        // 50/50 ERC4626(WETH) / USDC_AAVE
        poolState = await createAndInitPool(
            '50mERC4626-50USDC',
            [wrappedWeth, USDC.address],
            (address) =>
                isWrappedWeth(address)
                    ? parseEther('20')
                    : parseUnits('60000', USDC.decimals),
        );

        // 50/50 plain WETH / ERC4626(WETH): WETH enters twice, once as a pool
        // token and once as the ERC4626's underlying
        const mixed = await createAndInitPool(
            '50WETH-50mERC4626',
            [WETH.address, wrappedWeth],
            () => parseEther('5'),
        );
        // Keep the registered indices, but list the ERC4626 entry last so that
        // its underlying wins the WETH address lookup in the SDK token map
        mixedPoolState = {
            ...mixed,
            tokens: [...mixed.tokens].sort(
                (a, b) =>
                    Number(a.underlyingToken !== null) -
                    Number(b.underlyingToken !== null),
            ),
        };

        snapshot = await client.snapshot();
    }, 300_000);

    beforeEach(async () => {
        await client.revert({ id: snapshot });
        snapshot = await client.snapshot();
    });

    async function write(
        address: Address,
        abi: Abi,
        functionName: string,
        args: unknown[],
    ) {
        const hash = await client.writeContract({
            account: testAddress,
            chain: CHAINS[chainId],
            address,
            abi,
            functionName,
            args,
        });
        await client.waitForTransactionReceipt({ hash });
    }

    function isWrappedWeth(address: Address) {
        return address.toLowerCase() === wrappedWeth.toLowerCase();
    }

    /** Create and initialize a 50/50 weighted pool; returns its boosted pool state. */
    async function createAndInitPool(
        symbol: string,
        tokens: Address[],
        initAmount: (address: Address) => bigint,
    ): Promise<PoolStateWithUnderlyings> {
        const poolAddress = await doCreatePool({
            client,
            testAddress,
            createPoolInput: {
                poolType: PoolType.Weighted,
                symbol,
                tokens: tokens.map((address) => ({
                    address,
                    weight: parseEther('0.5'),
                    rateProvider: zeroAddress,
                    tokenType: TokenType.STANDARD,
                    paysYieldFees: false,
                })),
                swapFeePercentage: parseEther('0.01'),
                poolHooksContract: zeroAddress,
                pauseManager: testAddress,
                swapFeeManager: testAddress,
                poolCreator: testAddress,
                disableUnbalancedLiquidity: false,
                chainId,
                protocolVersion: 3,
                enableDonation: false,
            },
        });

        const initPoolState = await new InitPoolDataProvider(
            chainId,
            rpcUrl,
        ).getInitPoolData(poolAddress, PoolType.Weighted, 3);
        const initPoolInput = {
            amountsIn: initPoolState.tokens.map((t) => ({
                address: t.address,
                decimals: t.decimals,
                rawAmount: initAmount(t.address),
            })),
            minBptAmountOut: 0n,
            chainId,
        };
        const permit2 = await Permit2Helper.signInitPoolApproval({
            ...initPoolInput,
            client,
            owner: testAddress,
        });
        const initPool = new InitPool().buildCallWithPermit2(
            initPoolInput,
            initPoolState,
            permit2,
        );
        const initHash = await client.sendTransaction({
            account: testAddress,
            chain: CHAINS[chainId],
            to: initPool.to,
            data: initPool.callData,
            value: initPool.value,
        });
        await client.waitForTransactionReceipt({ hash: initHash });

        return {
            id: poolAddress,
            address: poolAddress,
            type: PoolType.Weighted,
            protocolVersion: 3,
            tokens: initPoolState.tokens.map((t) => ({
                index: t.index,
                address: t.address,
                decimals: t.decimals,
                underlyingToken: isWrappedWeth(t.address)
                    ? {
                          address: WETH.address,
                          decimals: WETH.decimals,
                          index: t.index,
                      }
                    : null,
            })),
        };
    }

    /** Donate WETH to the ERC4626 so each share is worth `bps` more WETH. */
    async function accrueYield(bps: bigint) {
        const totalAssets = await client.readContract({
            address: wrappedWeth,
            abi: mockERC4626Abi,
            functionName: 'totalAssets',
        });
        await write(WETH.address, erc20Abi, 'transfer', [
            wrappedWeth,
            (totalAssets * bps) / 10_000n,
        ]);
    }

    function underlyingTokensIn() {
        return poolState.tokens.map(
            (t) => t.underlyingToken?.address ?? t.address,
        );
    }

    function wethAmount(amounts: AddLiquidityBoostedQueryOutput['amountsIn']) {
        const amount = amounts.find((a) => a.token.isSameAddress(WETH.address));
        if (!amount) throw new Error('WETH not in amountsIn');
        return amount.amount;
    }

    async function queryAndBuild(
        input: AddLiquidityBoostedInput,
        wethIsEth: boolean,
    ) {
        const queryOutput = await addLiquidityBoosted.query(input, poolState);
        const call = addLiquidityBoosted.buildCall({
            ...queryOutput,
            slippage,
            wethIsEth,
        });
        return { queryOutput, call };
    }

    function send(call: AddLiquidityBuildCallOutput) {
        return sendTransactionGetBalances(
            [zeroAddress, WETH.address, USDC.address, poolState.address],
            client,
            testAddress,
            call.to,
            call.callData,
            call.value,
        );
    }

    function proportionalInput(): AddLiquidityBoostedInput {
        return {
            chainId,
            rpcUrl,
            kind: AddLiquidityKind.Proportional,
            referenceAmount: {
                address: poolState.address,
                rawAmount: parseEther('1'),
                decimals: 18,
            },
            tokensIn: underlyingTokensIn(),
        };
    }

    describe('proportional', () => {
        test('ETH: funds the slippage maximum, spends the quote and refunds the rest', async () => {
            const { queryOutput, call } = await queryAndBuild(
                proportionalInput(),
                true,
            );
            const quoted = wethAmount(queryOutput.amountsIn);
            expect(call.value).toBe(slippage.applyTo(quoted));

            const { transactionReceipt, balanceDeltas } = await send(call);
            const [ethSpent, wethDelta, usdcSpent, bptReceived] = balanceDeltas;

            expect(transactionReceipt.status).toBe('success');
            expect(ethSpent).toBe(quoted);
            expect(wethDelta).toBe(0n);
            expect(usdcSpent).toBe(
                queryOutput.amountsIn.find((a) =>
                    a.token.isSameAddress(USDC.address),
                )?.amount,
            );
            expect(bptReceived).toBe(queryOutput.bptOut.amount);
            expect(
                await client.getBalance({
                    address: AddressProvider.CompositeLiquidityRouter(chainId),
                }),
            ).toBe(0n);
        });

        test('ETH: succeeds when yield accrues within slippage', async () => {
            const { queryOutput, call } = await queryAndBuild(
                proportionalInput(),
                true,
            );
            const quoted = wethAmount(queryOutput.amountsIn);

            await accrueYield(30n); // +0.3% WETH per share, inside the 1% slippage

            const { transactionReceipt, balanceDeltas } = await send(call);
            const [ethSpent, , , bptReceived] = balanceDeltas;

            expect(transactionReceipt.status).toBe('success');
            expect(ethSpent).toBeGreaterThan(quoted);
            expect(ethSpent).toBeLessThan(call.value);
            expect(bptReceived).toBe(queryOutput.bptOut.amount);
        });

        test('ETH: reverts when yield exceeds slippage', async () => {
            const { call } = await queryAndBuild(proportionalInput(), true);

            await accrueYield(150n); // +1.5% WETH per share, beyond the 1% slippage

            const { transactionReceipt, balanceDeltas } = await send(call);
            expect(transactionReceipt.status).toBe('reverted');
            expect(balanceDeltas[3]).toBe(0n); // no BPT minted
        });

        test('WETH as ERC20: sends no ETH', async () => {
            const { queryOutput, call } = await queryAndBuild(
                proportionalInput(),
                false,
            );
            expect(call.value).toBe(0n);

            const { transactionReceipt, balanceDeltas } = await send(call);
            const [ethSpent, wethSpent, , bptReceived] = balanceDeltas;

            expect(transactionReceipt.status).toBe('success');
            expect(ethSpent).toBe(0n);
            expect(wethSpent).toBe(wethAmount(queryOutput.amountsIn));
            expect(bptReceived).toBe(queryOutput.bptOut.amount);
        });
    });

    describe('unbalanced', () => {
        test('ETH: sends exactly the WETH amount in', async () => {
            const wethIn = parseEther('0.5');
            const { queryOutput, call } = await queryAndBuild(
                {
                    chainId,
                    rpcUrl,
                    kind: AddLiquidityKind.Unbalanced,
                    amountsIn: [
                        {
                            address: WETH.address,
                            rawAmount: wethIn,
                            decimals: WETH.decimals,
                        },
                        {
                            address: USDC.address,
                            rawAmount: parseUnits('1500', USDC.decimals),
                            decimals: USDC.decimals,
                        },
                    ],
                },
                true,
            );
            expect(call.value).toBe(wethIn);

            const { transactionReceipt, balanceDeltas } = await send(call);
            const [ethSpent, wethDelta, , bptReceived] = balanceDeltas;

            expect(transactionReceipt.status).toBe('success');
            expect(ethSpent).toBe(wethIn);
            expect(wethDelta).toBe(0n);
            expect(bptReceived).toBeGreaterThanOrEqual(call.minBptOut.amount);
            expect(bptReceived).toBeLessThanOrEqual(queryOutput.bptOut.amount);
        });
    });

    describe('plain WETH + ERC4626(WETH) pool', () => {
        test('ETH proportional: funds both WETH legs and mints the quoted BPT', async () => {
            const queryOutput = await addLiquidityBoosted.query(
                {
                    chainId,
                    rpcUrl,
                    kind: AddLiquidityKind.Proportional,
                    referenceAmount: {
                        address: mixedPoolState.address,
                        rawAmount: parseEther('1'),
                        decimals: 18,
                    },
                    tokensIn: [WETH.address],
                },
                mixedPoolState,
            );

            // WETH is paid twice: once as the plain pool token and once as
            // the underlying wrapped into the ERC4626 share
            const wethAmountsIn = queryOutput.amountsIn.filter((a) =>
                a.token.isSameAddress(WETH.address),
            );
            expect(wethAmountsIn).toHaveLength(2);
            for (const a of wethAmountsIn) expect(a.amount).toBeGreaterThan(0n);
            expect(queryOutput.wrapUnderlying.filter(Boolean)).toHaveLength(1);

            const call = addLiquidityBoosted.buildCall({
                ...queryOutput,
                slippage,
                wethIsEth: true,
            });
            expect(call.value).toBe(
                call.maxAmountsIn[0].amount + call.maxAmountsIn[1].amount,
            );

            const { transactionReceipt, balanceDeltas } =
                await sendTransactionGetBalances(
                    [mixedPoolState.address],
                    client,
                    testAddress,
                    call.to,
                    call.callData,
                    call.value,
                );
            expect(transactionReceipt.status).toBe('success');
            expect(balanceDeltas[0]).toBe(queryOutput.bptOut.amount);
        });
    });
});
