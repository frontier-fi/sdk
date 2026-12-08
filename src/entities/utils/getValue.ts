import { NATIVE_ASSETS } from '@/utils';
import { TokenAmount } from '../tokenAmount';

export const getValue = (
    amountsIn: TokenAmount[],
    wethIsEth: boolean,
): bigint => {
    let value = 0n;
    if (wethIsEth) {
        for (const amountIn of amountsIn) {
            if (
                NATIVE_ASSETS[amountIn.token.chainId].isWrapped(amountIn.token)
            ) {
                value += amountIn.amount;
            }
        }
    }
    return value;
};
