// pnpm test createPool/gyroECLP/gyroECLP.validation.test.ts
import { GyroECLPMath } from '@frontier-fi/maths';
import {
    ChainId,
    CreatePool,
    CreatePoolGyroECLP,
    CreatePoolGyroECLPInput,
    DerivedEclpParams,
    PoolType,
    TokenType,
    computeDerivedEclpParams,
    gyroECLPPoolFactoryAbiExtended,
    inputValidationError,
} from 'src';
import { TOKENS } from 'test/lib/utils/addresses';
import {
    decodeFunctionData,
    getAddress,
    parseUnits,
    zeroAddress,
    zeroHash,
} from 'viem';

const {
    _ONE,
    _ONE_XP,
    _DERIVED_TAU_NORM_ACCURACY_XP,
    _DERIVED_DSQ_NORM_ACCURACY_XP,
    _MAX_STRETCH_FACTOR,
} = GyroECLPMath;

const chainId = ChainId.SEPOLIA;
const BAL = TOKENS[chainId].BAL;
const DAI = TOKENS[chainId].DAI;
const USDC = TOKENS[chainId].USDC;

describe('create GyroECLP pool input validations', () => {
    const createPool = new CreatePool();
    let createPoolInput: CreatePoolGyroECLPInput;
    let derivedEclpParams: DerivedEclpParams;

    beforeAll(async () => {
        // Start with a valid input and modify individual params to expect errors
        createPoolInput = {
            poolType: PoolType.GyroE,
            symbol: '50BAL-50DAI',
            tokens: [
                {
                    address: BAL.address,
                    rateProvider: zeroAddress,
                    tokenType: TokenType.STANDARD,
                    paysYieldFees: false,
                },
                {
                    address: DAI.address,
                    rateProvider: zeroAddress,
                    tokenType: TokenType.STANDARD,
                    paysYieldFees: false,
                },
            ],
            swapFeePercentage: 10000000000000000n,
            poolHooksContract: zeroAddress,
            pauseManager: zeroAddress,
            swapFeeManager: zeroAddress,
            disableUnbalancedLiquidity: false,
            chainId,
            protocolVersion: 3,
            enableDonation: false,
            eclpParams: {
                alpha: 998502246630054917n,
                beta: 1000200040008001600n,
                c: 707106781186547524n,
                s: 707106781186547524n,
                lambda: 4000000000000000000000n,
            },
        };

        derivedEclpParams = computeDerivedEclpParams(
            createPoolInput.eclpParams,
        );
    });

    // Helper function to modify input parameters succinctly
    const buildCallWithModifiedInput = (
        updates: Partial<
            Omit<CreatePoolGyroECLPInput, 'eclpParams' | 'derivedEclpParams'>
        > & {
            eclpParams?: Partial<CreatePoolGyroECLPInput['eclpParams']>;
        } = {},
    ) => {
        createPool.buildCall({
            ...createPoolInput,
            ...updates,
            eclpParams: {
                ...createPoolInput.eclpParams,
                ...updates.eclpParams,
            },
        });
    };

    // Helper function to validate modified derived ECLP params (which should error out)
    const validateModifiedDerivedParams = (
        updates: Partial<DerivedEclpParams>,
    ) => {
        const derivedEclpParams1 = {
            ...derivedEclpParams,
            ...updates,
            tauAlpha: {
                ...derivedEclpParams.tauAlpha,
                ...updates?.tauAlpha,
            },
            tauBeta: {
                ...derivedEclpParams.tauBeta,
                ...updates?.tauBeta,
            },
        };
        GyroECLPMath.validateDerivedParams(
            createPoolInput.eclpParams,
            derivedEclpParams1,
        );
    };

    test('Duplicate token addresses, expects error', async () => {
        const tokens: CreatePoolGyroECLPInput['tokens'] = [
            {
                address: BAL.address,
                rateProvider: zeroAddress,
                tokenType: TokenType.STANDARD,
                paysYieldFees: false,
            },
            {
                address: BAL.address,
                rateProvider: zeroAddress,
                tokenType: TokenType.STANDARD,
                paysYieldFees: false,
            },
        ];
        expect(() => buildCallWithModifiedInput({ tokens })).toThrowError(
            'Duplicate token addresses',
        );
    });

    test('Allows only two tokens', async () => {
        const tokens: CreatePoolGyroECLPInput['tokens'] = [
            {
                address: BAL.address,
                rateProvider: zeroAddress,
                tokenType: TokenType.STANDARD,
                paysYieldFees: false,
            },
            {
                address: DAI.address,
                rateProvider: zeroAddress,
                tokenType: TokenType.STANDARD,
                paysYieldFees: false,
            },
            {
                address: USDC.address,
                rateProvider: zeroAddress,
                tokenType: TokenType.STANDARD,
                paysYieldFees: false,
            },
        ];
        expect(() => buildCallWithModifiedInput({ tokens })).toThrowError(
            inputValidationError(
                'Create Pool',
                'GyroECLP pools support only two tokens on Frontier v3',
            ),
        );
    });

    describe.each([
        { name: 'CreatePool', builder: new CreatePool() },
        { name: 'CreatePoolGyroECLP', builder: new CreatePoolGyroECLP() },
    ])('$name', ({ builder }) => {
        test('rejects a token with rate and a zero address rate provider', () => {
            const [first, second] = createPoolInput.tokens;
            expect(() =>
                builder.buildCall({
                    ...createPoolInput,
                    tokens: [
                        first,
                        { ...second, tokenType: TokenType.TOKEN_WITH_RATE },
                    ],
                }),
            ).toThrow(
                'Only TokenType.STANDARD is allowed to have zeroAddress rateProvider',
            );
        });

        test('rejects an invalid base rotation norm', () => {
            for (const component of [1n, _ONE]) {
                expect(() =>
                    builder.buildCall({
                        ...createPoolInput,
                        eclpParams: {
                            ...createPoolInput.eclpParams,
                            c: component,
                            s: component,
                        },
                    }),
                ).toThrowError(
                    inputValidationError(
                        'Create Pool',
                        'Invalid base ECLP parameters',
                        'RotationVectorNotNormalized()',
                    ),
                );
            }
        });

        test.each([-1n, 0n, _ONE / 2n, _MAX_STRETCH_FACTOR + 1n])(
            'rejects lambda %s outside the supported range',
            (lambda) => {
                expect(() =>
                    builder.buildCall({
                        ...createPoolInput,
                        eclpParams: { ...createPoolInput.eclpParams, lambda },
                    }),
                ).toThrowError(
                    expect.objectContaining({
                        message: 'Invalid base ECLP parameters',
                        suggestion: `lambda must be >= ${_ONE} and <= ${_MAX_STRETCH_FACTOR}`,
                    }),
                );
            },
        );

        test('rejects a missing token before normalizing', () => {
            expect(() =>
                builder.buildCall({
                    ...createPoolInput,
                    tokens: [createPoolInput.tokens[0]],
                }),
            ).toThrow('Minimum of 2 tokens required');
        });

        test.each([
            { alpha: -1n, beta: _ONE },
            { alpha: 0n, beta: _ONE },
            { alpha: _ONE, beta: 0n },
            { alpha: _ONE, beta: -1n },
            { alpha: _ONE, beta: _ONE },
            { alpha: 2n * _ONE, beta: _ONE },
        ])(
            'rejects invalid input bounds $alpha and $beta',
            ({ alpha, beta }) => {
                for (const tokens of [
                    createPoolInput.tokens,
                    [...createPoolInput.tokens].reverse(),
                ]) {
                    expect(() =>
                        builder.buildCall({
                            ...createPoolInput,
                            tokens,
                            eclpParams: {
                                ...createPoolInput.eclpParams,
                                alpha,
                                beta,
                            },
                        }),
                    ).toThrow(
                        'ECLP price bounds must satisfy 0 < alpha < beta',
                    );
                }
            },
        );

        test.each([
            { alpha: _ONE, beta: 10n ** 36n + 1n },
            { alpha: 10n ** 36n - 1n, beta: 10n ** 36n },
        ])(
            'rejects bounds $alpha and $beta that collapse on inversion',
            ({ alpha, beta }) => {
                expect(() =>
                    builder.buildCall({
                        ...createPoolInput,
                        tokens: [...createPoolInput.tokens].reverse(),
                        eclpParams: {
                            ...createPoolInput.eclpParams,
                            alpha,
                            beta,
                        },
                    }),
                ).toThrow(
                    'Normalized ECLP price bounds must satisfy 0 < alpha < beta',
                );
            },
        );

        test('wraps a derivation failure for a one-unit price range', () => {
            expect(() =>
                builder.buildCall({
                    ...createPoolInput,
                    eclpParams: {
                        alpha: _ONE - 1n,
                        beta: _ONE,
                        c: _ONE,
                        s: 0n,
                        lambda: _ONE,
                    },
                }),
            ).toThrowError(
                expect.objectContaining({
                    name: 'Input Validation',
                    action: 'Create Pool',
                    message: 'Invalid derived ECLP parameters',
                    suggestion: expect.stringContaining(
                        'mulDenominator must be',
                    ),
                }),
            );
        });

        test('rejects a case-insensitive duplicate address', () => {
            const token = createPoolInput.tokens[0];
            expect(() =>
                builder.buildCall({
                    ...createPoolInput,
                    tokens: [
                        token,
                        { ...token, address: getAddress(token.address) },
                    ],
                }),
            ).toThrow('Duplicate token addresses');
        });

        test('accepts exact derived params with sorted tokens', () => {
            const input = { ...createPoolInput, salt: zeroHash };
            expect(builder.buildCall({ ...input, derivedEclpParams })).toEqual(
                builder.buildCall(input),
            );
        });

        test('rejects supplied derived params with reversed tokens', () => {
            expect(() =>
                builder.buildCall({
                    ...createPoolInput,
                    tokens: [...createPoolInput.tokens].reverse(),
                    derivedEclpParams,
                }),
            ).toThrow(
                'Tokens must be sorted by address when providing derivedEclpParams',
            );
        });

        test('rejects derived params that pass maths validation for a different curve', () => {
            const eclpParams = {
                ...createPoolInput.eclpParams,
                alpha: parseUnits('0.995', 18),
            };
            expect(() =>
                GyroECLPMath.validateDerivedParams(
                    eclpParams,
                    derivedEclpParams,
                ),
            ).not.toThrow();
            expect(() =>
                builder.buildCall({
                    ...createPoolInput,
                    eclpParams,
                    derivedEclpParams,
                }),
            ).toThrow('derivedEclpParams must exactly match');
        });

        test('rejects a one-unit change in a derived value', () => {
            expect(() =>
                builder.buildCall({
                    ...createPoolInput,
                    derivedEclpParams: {
                        ...derivedEclpParams,
                        w: derivedEclpParams.w + 1n,
                    },
                }),
            ).toThrow('derivedEclpParams must exactly match');
        });

        test('encodes sorted tokens and inverted params for reversed input without derived params', () => {
            const input = {
                ...createPoolInput,
                tokens: [...createPoolInput.tokens].reverse(),
                eclpParams: {
                    alpha: _ONE,
                    beta: 3n * _ONE,
                    c: parseUnits('0.6', 18),
                    s: parseUnits('0.8', 18),
                    lambda: createPoolInput.eclpParams.lambda,
                },
            };
            const { callData } = builder.buildCall(input);
            const { functionName, args } = decodeFunctionData({
                abi: gyroECLPPoolFactoryAbiExtended,
                data: callData,
            });
            const invertedParams = {
                alpha: _ONE / 3n,
                beta: _ONE,
                c: input.eclpParams.s,
                s: input.eclpParams.c,
                lambda: input.eclpParams.lambda,
            };

            expect(functionName).toBe('create');
            expect(args?.slice(2, 5)).toEqual([
                createPoolInput.tokens.map(({ address, ...config }) => ({
                    token: getAddress(address),
                    ...config,
                })),
                invertedParams,
                computeDerivedEclpParams(invertedParams),
            ]);
        });
    });

    describe('Validate Base Params', () => {
        test('RotationVectorSWrong()', async () => {
            expect(() =>
                buildCallWithModifiedInput({ eclpParams: { s: -1n } }),
            ).toThrowError(
                inputValidationError(
                    'Create Pool',
                    'Invalid base ECLP parameters',
                    's must be >= 0 and <= 1000000000000000000',
                ),
            );

            expect(() =>
                buildCallWithModifiedInput({
                    eclpParams: { s: _ONE + 1n },
                }),
            ).toThrowError(
                inputValidationError(
                    'Create Pool',
                    'Invalid base ECLP parameters',
                    's must be >= 0 and <= 1000000000000000000',
                ),
            );
        });

        test('RotationVectorCWrong()', async () => {
            expect(() =>
                buildCallWithModifiedInput({ eclpParams: { c: -1n } }),
            ).toThrowError(
                inputValidationError(
                    'Create Pool',
                    'Invalid base ECLP parameters',
                    'c must be >= 0 and <= 1000000000000000000',
                ),
            );

            expect(() =>
                buildCallWithModifiedInput({
                    eclpParams: { c: _ONE + 1n },
                }),
            ).toThrowError(
                inputValidationError(
                    'Create Pool',
                    'Invalid base ECLP parameters',
                    'c must be >= 0 and <= 1000000000000000000',
                ),
            );
        });
    });

    // NB We have moved derived params calculation inside buildCall(), so this checks if GyroECLPMath.validateDerivedParams() actually validates anything right.
    describe('Validate Derived Params', () => {
        const denominatorParams = {
            u: 0n,
            v: _ONE_XP,
            w: 0n,
            z: 0n,
            dSq: _ONE_XP,
        };

        test('DerivedTauAlphaYWrong()', async () => {
            expect(() =>
                validateModifiedDerivedParams({
                    tauAlpha: { x: derivedEclpParams.tauAlpha.x, y: -1n },
                }),
            ).toThrowError('tauAlpha.y must be > 0');
        });

        test('DerivedTauBetaYWrong()', async () => {
            expect(() =>
                validateModifiedDerivedParams({
                    tauBeta: { x: derivedEclpParams.tauBeta.x, y: -1n },
                }),
            ).toThrowError('tauBeta.y must be > 0');
        });

        test('DerivedTauXWrong()', async () => {
            expect(() =>
                validateModifiedDerivedParams({
                    tauBeta: {
                        x: derivedEclpParams.tauAlpha.x,
                        y: derivedEclpParams.tauBeta.y,
                    },
                }),
            ).toThrowError('tauBeta.x must be > tauAlpha.x');
        });

        test('DerivedTauAlphaNotNormalized()', async () => {
            expect(() =>
                validateModifiedDerivedParams({
                    tauAlpha: {
                        x: 0n,
                        y: _ONE_XP - _DERIVED_TAU_NORM_ACCURACY_XP - 1n,
                    },
                }),
            ).toThrowError('RotationVectorNotNormalized()');

            expect(() =>
                validateModifiedDerivedParams({
                    tauAlpha: {
                        x: 0n,
                        y: _ONE_XP + _DERIVED_TAU_NORM_ACCURACY_XP + 1n,
                    },
                }),
            ).toThrowError('RotationVectorNotNormalized()');
        });

        test('rejects a non-unit tauBeta with a valid tauAlpha', () => {
            expect(() =>
                validateModifiedDerivedParams({
                    tauBeta: {
                        ...derivedEclpParams.tauBeta,
                        y:
                            derivedEclpParams.tauBeta.y +
                            10n * _DERIVED_TAU_NORM_ACCURACY_XP,
                    },
                }),
            ).toThrow('DerivedTauBetaNotNormalized()');
        });

        test.each([0n, _ONE_XP])(
            'rejects a nonpositive invariant denominator for v=%s',
            (v) => {
                expect(() =>
                    validateModifiedDerivedParams({ ...denominatorParams, v }),
                ).toThrow('Invariant denominator must be > 0');
            },
        );

        test.each([
            { name: 'rounds to zero', updates: { v: -(10n ** 58n) } },
            { name: 'exceeds the maximum', updates: { z: 10n ** 35n } },
        ])('rejects an invariant reciprocal that $name', ({ updates }) => {
            expect(() =>
                validateModifiedDerivedParams({
                    ...denominatorParams,
                    ...updates,
                }),
            ).toThrow('mulDenominator must be >= 1 and <=');
        });

        test('Derived parameters u, v, w, z limits', async () => {
            expect(() =>
                validateModifiedDerivedParams({ u: _ONE_XP + 1n }),
            ).toThrowError(`u must be <= ${_ONE_XP}`);

            expect(() =>
                validateModifiedDerivedParams({ v: _ONE_XP + 1n }),
            ).toThrowError(`v must be <= ${_ONE_XP}`);

            expect(() =>
                validateModifiedDerivedParams({ w: _ONE_XP + 1n }),
            ).toThrowError(`w must be <= ${_ONE_XP}`);

            expect(() =>
                validateModifiedDerivedParams({ z: _ONE_XP + 1n }),
            ).toThrowError(`z must be <= ${_ONE_XP}`);
        });

        test('DerivedDsqWrong()', async () => {
            expect(() =>
                validateModifiedDerivedParams({
                    dSq: _ONE_XP - _DERIVED_DSQ_NORM_ACCURACY_XP - 1n,
                }),
            ).toThrowError('DerivedDsqWrong()');

            expect(() =>
                validateModifiedDerivedParams({
                    dSq: _ONE_XP + _DERIVED_DSQ_NORM_ACCURACY_XP + 1n,
                }),
            ).toThrowError('DerivedDsqWrong()');
        });
    });

    test('Derived params match expectation', async () => {
        expect(derivedEclpParams).to.deep.equal({
            tauAlpha: {
                x: -94861212813096057289512505574275160547n,
                y: 31644119574235279926451292677567331630n,
            },
            tauBeta: {
                x: 37142269533113549537591131345643981951n,
                y: 92846388265400743995957747409218517601n,
            },
            u: 66001741173104803338721745994955553010n,
            v: 62245253919818011890633399060291020887n,
            w: 30601134345582732000058913853921008022n,
            z: -28859471639991253843240999485797747790n,
            dSq: 99999999999999999886624093342106115200n,
        });
    });
});
