---
'@frontier-fi/sdk': patch
---

Fund proportional native-ETH add-liquidity calls up to the slippage-adjusted maximum, including boosted pools. Apply the same maximum to single-token exact-out calldata and native-ETH funding. In boosted pools where WETH is both a pool token and an ERC4626 underlying, fund every WETH leg.
