import { frontierRouterAbiExtended } from '@/abi';
import {
    AddLiquidity,
    AddLiquidityKind,
    type AddLiquidityV3BuildCallInput,
    AddressProvider,
    ChainId,
    NATIVE_ASSETS,
    type Permit2,
    Slippage,
    Token,
    TokenAmount,
} from '@/index';
import { decodeFunctionData, parseEther } from 'viem';
import { describe, expect, it } from 'vitest';

const chainId = ChainId.SEPOLIA;
const poolId = '0x0000000000000000000000000000000000000020';
const weth = new Token(chainId, NATIVE_ASSETS[chainId].wrapped, 18);
const other = new Token(
    chainId,
    '0x0000000000000000000000000000000000000010',
    18,
);
const bpt = new Token(chainId, poolId, 18);
const quotedAmount = parseEther('1');
const slippage = Slippage.fromPercentage('1');
const maxAmount = slippage.applyTo(quotedAmount);
const addLiquidity = new AddLiquidity();

function singleTokenInput(
    tokens: Token[],
    tokenInIndex: number,
    wethIsEth: boolean,
): AddLiquidityV3BuildCallInput {
    return {
        poolType: 'WEIGHTED',
        poolId,
        addLiquidityKind: AddLiquidityKind.SingleToken,
        bptOut: TokenAmount.fromRawAmount(bpt, parseEther('1')),
        amountsIn: tokens.map((token, index) =>
            TokenAmount.fromRawAmount(
                token,
                index === tokenInIndex ? quotedAmount : 0n,
            ),
        ),
        tokenInIndex,
        chainId,
        protocolVersion: 3,
        to: AddressProvider.Router(chainId),
        userData: '0x',
        slippage,
        wethIsEth,
    };
}

const permit2: Permit2 = {
    batch: {
        details: [],
        spender: AddressProvider.Router(chainId),
        sigDeadline: 0n,
    },
    signature: '0x',
};

describe('single-token exact-out add-liquidity funding', () => {
    it.each([
        { tokens: [weth, other], tokenInIndex: 0 },
        { tokens: [other, weth], tokenInIndex: 1 },
    ])(
        'encodes and funds the slippage maximum with WETH at index $tokenInIndex',
        ({ tokens, tokenInIndex }) => {
            const tx = addLiquidity.buildCall(
                singleTokenInput(tokens, tokenInIndex, true),
            );
            const decoded = decodeFunctionData({
                abi: frontierRouterAbiExtended,
                data: tx.callData,
            });

            expect(decoded.functionName).toBe(
                'addLiquiditySingleTokenExactOut',
            );
            expect(decoded.args?.[1]?.toString().toLowerCase()).toBe(
                weth.address.toLowerCase(),
            );
            expect(decoded.args?.[2]).toBe(maxAmount);
            expect(tx.maxAmountsIn.map((amount) => amount.amount)).toEqual(
                tokens.map((_, index) =>
                    index === tokenInIndex ? maxAmount : 0n,
                ),
            );
            expect(tx.value).toBe(maxAmount);
        },
    );

    it('sends no ETH when WETH is supplied as an ERC-20', () => {
        const tx = addLiquidity.buildCall(
            singleTokenInput([weth, other], 0, false),
        );
        const decoded = decodeFunctionData({
            abi: frontierRouterAbiExtended,
            data: tx.callData,
        });

        expect(decoded.args?.[2]).toBe(maxAmount);
        expect(tx.value).toBe(0n);
    });

    it('applies the slippage maximum to another ERC-20 without sending ETH', () => {
        const tx = addLiquidity.buildCall(
            singleTokenInput([weth, other], 1, true),
        );
        const decoded = decodeFunctionData({
            abi: frontierRouterAbiExtended,
            data: tx.callData,
        });

        expect(decoded.args?.[1]).toBe(other.address);
        expect(decoded.args?.[2]).toBe(maxAmount);
        expect(tx.value).toBe(0n);
    });

    it('retains the native maximum in Permit2-wrapped calls', () => {
        const input = singleTokenInput([weth, other], 0, true);
        const direct = addLiquidity.buildCall(input);
        const wrapped = addLiquidity.buildCallWithPermit2(input, permit2);
        const decoded = decodeFunctionData({
            abi: frontierRouterAbiExtended,
            data: wrapped.callData,
        });

        expect(wrapped.value).toBe(maxAmount);
        expect(decoded.functionName).toBe('permitBatchAndCall');
        expect(decoded.args?.at(-1)).toEqual([direct.callData]);
    });
});
