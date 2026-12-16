# Cronos mainnet deployment

`scripts/cronos-mainnet-deployment.js` prepares and checks the bridge vault
and the bootstrap escrow. It never reads a key and never sends a transaction:
it writes an unsigned transaction, the deployer signs it elsewhere, and the
script then checks what is on Cronos. Nothing is deployed on mainnet yet.

## Values fixed in the code

| Value | Setting |
|---|---|
| Chain | Cronos, chain ID 25 |
| Asset | XTC `0xE45FE733BC8617FA6DAC8437FC44B5FFFA949991` |
| Route | `XTC:CRONOS:25:XITCOIN`, `0x06ea306c4bcbb00ceb2c987f7cc99800b5eef7b11990107f0a877f84811ff890` |
| Bootstrap reserve | 41,000,000 XTC, funded by and refundable only to the treasury `0x8515a588723f0b69492eb694d8e9A34CCFd275b1` |
| Per transfer, each way | 1,500,000,000 XTC |
| Per day, each way | 1,500,000,000 XTC |
| Total locked | 5,250,000,000 XTC |
| Limit increase delay | 7 days |
| Recovery delay | 30 days |
| Recovery admin | XTC timelock `0x33221850aDC263Ea61cF64662CDa2E7D654eD409` |
| Start | paused |

Changing one of them is a reviewed change of
`scripts/lib/cronos-mainnet-plan.js`. The mainnet genesis and the relayer must
use the same route ID.

## Plan file

```json
{
  "bridgeSigners": ["0x…", "0x…", "0x…"],
  "guardian": "0x…",
  "decisionSigners": ["0x…", "0x…", "0x…"],
  "vault": "0x…",
  "genesisHash": "0x…"
}
```

`vault` and `genesisHash` (SHA-256 of the final genesis file) are added after
the vault exists and the genesis is built. The seven role addresses must be
distinct. Testnet addresses, the treasury and the published contracts are
refused, and so are owners of the XTC Safe as bridge signer or guardian.

## Order

Set `CRONOS_MAINNET_RPC_URL`, then:

1. `node scripts/cronos-mainnet-deployment.js prepare vault plan.json vault-tx.json`
2. Sign and send `vault-tx.json` with the deployer.
3. `node scripts/cronos-mainnet-deployment.js check vault plan.json VAULT_TX`
4. Build the genesis with that vault address and validate it; add `vault` and
   `genesisHash` to the plan.
5. `node scripts/cronos-mainnet-deployment.js prepare escrow plan.json escrow-tx.json VAULT_TX`
6. Sign and send `escrow-tx.json`.
7. `node scripts/cronos-mainnet-deployment.js check escrow plan.json VAULT_TX ESCROW_TX`
8. Only then fund the escrow, as described in [`BOOTSTRAP_ESCROW.md`](BOOTSTRAP_ESCROW.md).

`prepare` runs the constructor against the current mainnet state before
writing the file. `check` requires a creation transaction that carries exactly
the compiled bytecode and the expected constructor arguments, then reads every
setting back. Both checks are for new contracts: they refuse a vault that was
already unpaused or changed, and an escrow already funded.
