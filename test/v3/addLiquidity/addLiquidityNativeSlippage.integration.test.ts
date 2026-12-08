// pnpm test -- v3/addLiquidity/addLiquidityNativeSlippage.integration.test.ts
//
// Regression: when paying WETH as native ETH, the pool can move between query
// and execution. The built tx must still succeed as long as the move stays
// within slippage, because `value` has to cover the slippage-adjusted maximum
// encoded in the calldata (the Router refunds any unused ETH).
import { config } from 'dotenv';
config();

import { frontierRouterAbiExtended, vaultExtensionAbi_V3 } from '@/abi';
import {
    AddLiquidity,
    type AddLiquidityBuildCallOutput,
    type AddLiquidityInput,
    AddLiquidityKind,
    type AddLiquidityQueryOutput,
    AddressProvider,
    CHAINS,
    ChainId,
    PERMIT2,
    type PoolState,
    PoolType,
    type PublicWalletClient,
    Slippage,
} from '@/index';
import {
    http,
    type Address,
    type Hex,
    type TestActions,
    createTestClient,
    parseEther,
    parseUnits,
    publicActions,
    walletActions,
    zeroAddress,
} from 'viem';
import { ANVIL_NETWORKS, startFork } from '../../anvil/anvil-global-setup';
import {
    POOLS,
    TOKENS,
    approveSpenderOnTokens,
    approveTokens,
    sendTransactionGetBalances,
    setTokenBalances,
} from '../../lib/utils';

const chainId = ChainId.SEPOLIA;
const pool = POOLS[chainId].MOCK_WETH_USDC_POOL;
const USDC = TOKENS[chainId].USDC_AAVE;
const WETH = TOKENS[chainId].WETH;
const slippage = Slippage.fromPercentage('1');

const poolState: PoolState = {
    id: pool.id,
    address: pool.address,
    type: PoolType.Weighted,
    protocolVersion: 3,
    tokens: [
        { address: USDC.address, decimals: USDC.decimals, index: 0 },
        { address: WETH.address, decimals: WETH.decimals, index: 1 },
    ],
};

describe('add liquidity with native ETH when the pool moves before execution', () => {
    let client: PublicWalletClient & TestActions;
    let rpcUrl: string;
    let testAddress: Address;
    let otherAddress: Address;
    let snapshot: Hex;
    const addLiquidity = new AddLiquidity();

    beforeAll(async () => {
        ({ rpcUrl } = await startFork(ANVIL_NETWORKS[ChainId[chainId]]));
        client = createTestClient({
            mode: 'anvil',
            chain: CHAINS[chainId],
            transport: http(rpcUrl),
        })
            .extend(publicActions)
            .extend(walletActions);
        [testAddress, otherAddress] = await client.getAddresses();

        // Anvil's default accounts carry EIP-7702 delegation code on Sepolia,
        // which can forward ETH they receive. Strip it so ETH refunds are
        // observable as balance deltas.
        await client.setCode({ address: testAddress, bytecode: '0x' });

        const tokens = poolState.tokens.map((t) => t.address);
        await setTokenBalances(
            client,
            testAddress,
            tokens,
            [USDC.slot, WETH.slot] as number[],
            poolState.tokens.map((t) => parseUnits('100', t.decimals)),
        );
        await approveSpenderOnTokens(
            client,
            testAddress,
            tokens,
            PERMIT2[chainId],
        );
        await approveTokens(client, testAddress, tokens);

        snapshot = await client.snapshot();
    });

    beforeEach(async () => {
        await client.revert({ id: snapshot });
        snapshot = await client.snapshot();
    });

    /** Swap WETH (as ETH) into the pool so each BPT is backed by `bps` more WETH. */
    async function moveWethPerBpt(bps: bigint) {
        const [, , balancesRaw] = await client.readContract({
            address: AddressProvider.Vault(chainId),
            abi: vaultExtensionAbi_V3,
            functionName: 'getPoolTokenInfo',
            args: [pool.address],
        });
        const wethIndex = poolState.tokens.findIndex(
            (t) => t.address === WETH.address,
        );
        const amountIn = (balancesRaw[wethIndex] * bps) / 10_000n;
        const hash = await client.writeContract({
            account: otherAddress,
            chain: CHAINS[chainId],
            address: AddressProvider.Router(chainId),
            abi: frontierRouterAbiExtended,
            functionName: 'swapSingleTokenExactIn',
            args: [
                pool.address,
                WETH.address,
                USDC.address,
                amountIn,
                0n,
                2n ** 64n,
                true,
                '0x',
            ],
            value: amountIn,
        });
        await client.waitForTransactionReceipt({ hash });
    }

    function nativeAmount(amounts: AddLiquidityQueryOutput['amountsIn']) {
        const amount = amounts.find((a) => a.token.isSameAddress(WETH.address));
        if (!amount) throw new Error('WETH not in amountsIn');
        return amount.amount;
    }

    async function queryAndBuild(input: AddLiquidityInput) {
        const queryOutput = await addLiquidity.query(input, poolState);
        const call: AddLiquidityBuildCallOutput = addLiquidity.buildCall({
            ...queryOutput,
            slippage,
            wethIsEth: true,
            userData: '0x',
        });
        return { queryOutput, call };
    }

    function send(call: AddLiquidityBuildCallOutput) {
        return sendTransactionGetBalances(
            [zeroAddress, WETH.address, pool.address],
            client,
            testAddress,
            call.to,
            call.callData,
            call.value,
        );
    }

    describe.each([
        {
            name: 'proportional',
            input: {
                chainId,
                rpcUrl: '',
                kind: AddLiquidityKind.Proportional,
                referenceAmount: {
                    address: pool.address,
                    rawAmount: parseEther('0.001'),
                    decimals: 18,
                },
            } as AddLiquidityInput,
        },
        {
            name: 'single token exact out',
            input: {
                chainId,
                rpcUrl: '',
                kind: AddLiquidityKind.SingleToken,
                tokenIn: WETH.address,
                bptOut: {
                    address: pool.address,
                    rawAmount: parseEther('0.001'),
                    decimals: 18,
                },
            } as AddLiquidityInput,
        },
    ])('$name', ({ input }) => {
        test('funds up to the slippage maximum', async () => {
            const { queryOutput, call } = await queryAndBuild({
                ...input,
                rpcUrl,
            });
            const quoted = nativeAmount(queryOutput.amountsIn);
            expect(call.value).toBe(slippage.applyTo(quoted));
            expect(call.value).toBe(nativeAmount(call.maxAmountsIn));
        });

        test('succeeds and refunds unused ETH when the pool moves within slippage', async () => {
            const { queryOutput, call } = await queryAndBuild({
                ...input,
                rpcUrl,
            });
            const quoted = nativeAmount(queryOutput.amountsIn);

            await moveWethPerBpt(30n); // +0.3% WETH per BPT, inside the 1% slippage

            const { transactionReceipt, balanceDeltas } = await send(call);
            const [ethSpent, wethDelta, bptReceived] = balanceDeltas;

            expect(transactionReceipt.status).toBe('success');
            expect(ethSpent).toBeGreaterThan(quoted);
            expect(ethSpent).toBeLessThan(call.value);
            expect(wethDelta).toBe(0n);
            expect(bptReceived).toBe(queryOutput.bptOut.amount);
            expect(
                await client.getBalance({
                    address: AddressProvider.Router(chainId),
                }),
            ).toBe(0n);
        });

        test('reverts when the pool moves beyond slippage', async () => {
            const { call } = await queryAndBuild({ ...input, rpcUrl });

            await moveWethPerBpt(150n); // +1.5% WETH per BPT, beyond the 1% slippage

            const { transactionReceipt, balanceDeltas } = await send(call);
            expect(transactionReceipt.status).toBe('reverted');
            expect(balanceDeltas[2]).toBe(0n); // no BPT minted
        });
    });
});
