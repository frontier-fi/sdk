---
"@frontier-fi/sdk": major
---

Validate Gyro E-CLP price bounds and require supplied derived parameters to match the SDK's calculation exactly.

Callers that previously supplied custom `derivedEclpParams` can omit the field to let the SDK sort the tokens and calculate the derived values. To keep using the field, normalize the token order and base parameters with `normalizeEclpParamsAndTokens`, then pass the exact output of `computeDerivedEclpParams` for those base parameters.
