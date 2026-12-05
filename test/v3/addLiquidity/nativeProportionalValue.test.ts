import {
    frontierCompositeLiquidityRouterBoostedAbiExtended,
    frontierRouterAbiExtended,
} from '@/abi';
import {
    AddLiquidity,
    type AddLiquidityBoostedBuildCallInput,
    AddLiquidityBoostedV3,
    type AddLiquidityBuildCallOutput,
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
import { type Abi, decodeFunctionData, parseEther } from 'viem';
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
const quotedNativeAmount = parseEther('1');
const amountsIn = [
    TokenAmount.fromRawAmount(weth, quotedNativeAmount),
    TokenAmount.fromRawAmount(other, parseEther('2')),
];
const slippage = Slippage.fromPercentage('1');
const expectedMaxAmountsIn = amountsIn.map((amount) =>
    slippage.applyTo(amount.amount),
);

const regular = new AddLiquidity();
const boosted = new AddLiquidityBoostedV3();

function regularInput(
    addLiquidityKind: AddLiquidityKind,
    wethIsEth: boolean,
): AddLiquidityV3BuildCallInput {
    return {
        poolType: 'WEIGHTED',
        poolId,
        addLiquidityKind,
        bptOut: TokenAmount.fromRawAmount(bpt, parseEther('1')),
        amountsIn,
        chainId,
        protocolVersion: 3,
        to: AddressProvider.Router(chainId),
        userData: '0x',
        slippage,
        wethIsEth,
    };
}

function boostedInput(
    addLiquidityKind: AddLiquidityKind,
    wethIsEth: boolean,
): AddLiquidityBoostedBuildCallInput {
    return {
        ...regularInput(addLiquidityKind, wethIsEth),
        to: AddressProvider.CompositeLiquidityRouter(chainId),
        wrapUnderlying: [false, false],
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

const builders: {
    name: string;
    abi: Abi;
    maxAmountsIndex: number;
    proportionalFunction: string;
    unbalancedFunction: string;
    build: (
        kind: AddLiquidityKind,
        wethIsEth: boolean,
    ) => AddLiquidityBuildCallOutput;
    buildWithPermit2: (
        kind: AddLiquidityKind,
        wethIsEth: boolean,
    ) => AddLiquidityBuildCallOutput;
}[] = [
    {
        name: 'regular',
        abi: frontierRouterAbiExtended,
        maxAmountsIndex: 1,
        proportionalFunction: 'addLiquidityProportional',
        unbalancedFunction: 'addLiquidityUnbalanced',
        build: (kind, wethIsEth) =>
            regular.buildCall(regularInput(kind, wethIsEth)),
        buildWithPermit2: (kind, wethIsEth) =>
            regular.buildCallWithPermit2(
                regularInput(kind, wethIsEth),
                permit2,
            ),
    },
    {
        name: 'boosted',
        abi: frontierCompositeLiquidityRouterBoostedAbiExtended,
        maxAmountsIndex: 2,
        proportionalFunction: 'addLiquidityProportionalToERC4626Pool',
        unbalancedFunction: 'addLiquidityUnbalancedToERC4626Pool',
        build: (kind, wethIsEth) =>
            boosted.buildCall(boostedInput(kind, wethIsEth)),
        buildWithPermit2: (kind, wethIsEth) =>
            boosted.buildCallWithPermit2(
                boostedInput(kind, wethIsEth),
                permit2,
            ),
    },
];

describe.each(builders)('$name add-liquidity native funding', (builder) => {
    it('funds the proportional calldata maximum when WETH is paid as ETH', () => {
        const tx = builder.build(AddLiquidityKind.Proportional, true);
        const decoded = decodeFunctionData({
            abi: builder.abi,
            data: tx.callData,
        });

        expect(decoded.functionName).toBe(builder.proportionalFunction);
        expect(decoded.args?.[builder.maxAmountsIndex]).toEqual(
            expectedMaxAmountsIn,
        );
        expect(tx.maxAmountsIn.map((amount) => amount.amount)).toEqual(
            expectedMaxAmountsIn,
        );
        expect(tx.value).toBe(expectedMaxAmountsIn[0]);
    });

    it('sends no ETH for a non-native proportional add', () => {
        const tx = builder.build(AddLiquidityKind.Proportional, false);
        expect(tx.value).toBe(0n);
    });

    it('sends only the specified ETH for an unbalanced exact-in add', () => {
        const tx = builder.build(AddLiquidityKind.Unbalanced, true);
        const decoded = decodeFunctionData({
            abi: builder.abi,
            data: tx.callData,
        });

        expect(decoded.functionName).toBe(builder.unbalancedFunction);
        expect(decoded.args?.[builder.maxAmountsIndex]).toEqual(
            amountsIn.map((amount) => amount.amount),
        );
        expect(tx.value).toBe(quotedNativeAmount);
    });

    it('preserves the ETH value through the Permit2 wrapper', () => {
        const direct = builder.build(AddLiquidityKind.Proportional, true);
        const wrapped = builder.buildWithPermit2(
            AddLiquidityKind.Proportional,
            true,
        );
        const decoded = decodeFunctionData({
            abi: frontierRouterAbiExtended,
            data: wrapped.callData,
        });

        expect(wrapped.value).toBe(direct.value);
        expect(decoded.functionName).toBe('permitBatchAndCall');
        expect(decoded.args?.at(-1)).toEqual([direct.callData]);
    });
});
