import { NATIVE_ASSETS } from '@/utils';
import { TokenAmount } from '../tokenAmount';

/**
 * Native value for a call that wraps ETH. Assumes at most one wrapped-native
 * entry in amountsIn; boosted adds, where WETH can settle in several legs,
 * compute their own value.
 */
export const getValue = (
    amountsIn: TokenAmount[],
    wethIsEth: boolean,
): bigint => {
    let value = 0n;
    if (wethIsEth) {
        value =
            amountsIn.find((a) =>
                NATIVE_ASSETS[a.token.chainId].isWrapped(a.token),
            )?.amount ?? 0n;
    }
    return value;
};
