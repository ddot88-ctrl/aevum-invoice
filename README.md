# Aevum Invoices

One complete stablecoin payment flow on **Aevum Testnet (chain 44005)** for the
**Aevum Builder Challenge #1** (Invoice Payments track).

Merchants create invoices denominated in **tUSD8** (`0x456569838f1d43009A91ebA4263147Afd7233483`,
6 decimals). Payers settle by approve + pay, or in one step via EIP-2612 `permit`.
Funds move directly payer → merchant; the contract never holds funds.

## Contracts

- `src/InvoicePay.sol` — `createInvoice(amount, dueDate, memo)`,
  `payInvoice(id)`, `payInvoiceWithPermit(id, deadline, v, r, s)`,
  `cancelInvoice(id)` (merchant, only while unpaid),
  `refundInvoice(id)` (merchant, only after payment, full refund),
  `getInvoice(id)`. ReentrancyGuard, no admin, no backdoors.

**Deployed (Aevum Testnet 44005):**
[`0x221936F24484f09c912CF534c4f1Ad3dfd0d31B2`](https://explorer-test.qday.info/address/0x221936F24484f09c912CF534c4f1Ad3dfd0d31B2)
— verified on Blockscout (solc 0.8.34, `evm_version = "shanghai"`).
Live demo: https://ddot88-ctrl.github.io/aevum-invoice/

> EVM note: Aevum Testnet does not support Cancun opcodes — a Cancun build
> makes `getInvoice` revert with `invalid opcode: MCOPY`. The contract is
> compiled for Shanghai (0 MCOPY in the bytecode). End-to-end verified live:
> invoice #1 (0.01 tUSD8, memo "E2E test") created, approved, paid, and
> readable via `getInvoice` on the live site.

## Test

```bash
forge test
# Fork test against the real tUSD8 (permit + metadata on chain 44005):
forge test --match-contract PermitForkTest --fork-url https://rpc-test.qday.info
```

## Deploy (Aevum Testnet)

```bash
PRIVATE_KEY=$(sed -n '3p' ../deployer-key.txt | awk '{print $3}') \
forge script script/Deploy.s.sol:Deploy \
  --rpc-url https://rpc-test.qday.info --broadcast -vv
```

Verify on Blockscout:

```bash
forge verify-contract --chain-id 44005 --verifier blockscout \
  --verifier-url https://explorer-test.qday.info/api \
  <CONTRACT_ADDRESS> src/InvoicePay.sol:InvoicePay
```

## Frontend (static site, GitHub Pages)

`frontend/` — no build step: `index.html` + `app.js` (ethers v6 from jsDelivr CDN).
Open `frontend/index.html` via any static host or GitHub Pages (publish the
`frontend/` folder). Connect wallet → auto-switch/add Aevum Testnet (44005) →
create invoices, look one up by ID, pay (approve + pay, or 1-tx EIP-2612
permit), cancel / refund (merchant only), recent invoices list. Balances and
allowance shown live. Testnet only.

## Agent payments (CLI)

`agent-pay.js` — pay an invoice from an agent wallet (Node + ethers):

```bash
npm install
PRIVATE_KEY=0x... node agent-pay.js <invoiceId> [--dry-run]
```

Testnet-only key. `--dry-run` simulates first and stops before broadcast.
The script also simulates before every real broadcast, checks the invoice is
Open and unexpired, and approves tUSD8 only if allowance is short.

## Network

- Chain: Aevum Testnet, chain id 44005
- RPC: https://rpc-test.qday.info
- Explorer: https://explorer-test.qday.info
- Faucet: https://faucet.qday.info (5 tQDAY + 1 tUSD8 per claim, 24h limit per address)

## License

MIT
