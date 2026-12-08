// agent-pay.js — pay an Aevum Invoices invoice from the command line (agent wallet).
// Aevum Testnet only (chain 44005). Usage:
//   npm install            # once, installs ethers
//   PRIVATE_KEY=0x... node agent-pay.js <invoiceId> [--dry-run]
// The key must be a TESTNET-ONLY agent key. Never use a mainnet key here.
// --dry-run simulates payInvoice via eth_call first and stops before broadcast.
import { Contract, JsonRpcProvider, Wallet, formatUnits } from "ethers";

const RPC_URL = process.env.RPC_URL || "https://rpc-test.qday.info";
const EXPLORER = "https://explorer-test.qday.info";
const TOKEN = "0x456569838f1d43009A91ebA4263147Afd7233483"; // tUSD8, 6 decimals
const INVOICE_PAY = "0x221936F24484f09c912CF534c4f1Ad3dfd0d31B2";
const TOKEN_DECIMALS = 6;

const INVOICE_ABI = [
  "function payInvoice(uint256 id)",
  "function getInvoice(uint256 id) view returns (tuple(uint256 id, address merchant, address payer, uint256 amount, uint256 dueDate, uint256 createdAt, uint256 paidAt, uint8 status, string memo))",
];
const ERC20_ABI = [
  "function balanceOf(address) view returns (uint256)",
  "function allowance(address owner, address spender) view returns (uint256)",
  "function approve(address spender, uint256 amount) returns (bool)",
];
const STATUS = ["Open", "Paid", "Cancelled", "Refunded"];

const id = process.argv[2];
const dryRun = process.argv.includes("--dry-run");
if (!id || Number.isNaN(Number(id))) {
  console.error("Usage: PRIVATE_KEY=0x... node agent-pay.js <invoiceId> [--dry-run]");
  process.exit(2);
}
const pk = process.env.PRIVATE_KEY;
if (!pk) {
  console.error("PRIVATE_KEY env var is required (testnet-only agent key).");
  process.exit(2);
}

const provider = new JsonRpcProvider(RPC_URL, 44005);
const wallet = new Wallet(pk, provider);
const invoicePay = new Contract(INVOICE_PAY, INVOICE_ABI, wallet);
const token = new Contract(TOKEN, ERC20_ABI, wallet);
const readPay = new Contract(INVOICE_PAY, INVOICE_ABI, provider);

const inv = await readPay.getInvoice(id);
const status = STATUS[Number(inv.status)];
console.log(`Invoice #${inv.id}: ${formatUnits(inv.amount, TOKEN_DECIMALS)} tUSD8, status ${status}, merchant ${inv.merchant}, memo "${inv.memo}", due ${new Date(Number(inv.dueDate) * 1000).toISOString()}`);
if (status !== "Open") { console.error("Not open — nothing to pay."); process.exit(1); }
if (Date.now() / 1000 > Number(inv.dueDate)) { console.error("Expired — refusing to pay."); process.exit(1); }

const [bal, allow, gas] = await Promise.all([
  token.balanceOf(wallet.address),
  token.allowance(wallet.address, INVOICE_PAY),
  provider.getBalance(wallet.address),
]);
console.log(`Agent ${wallet.address}: tUSD8 ${formatUnits(bal, TOKEN_DECIMALS)}, allowance ${formatUnits(allow, TOKEN_DECIMALS)}, tQDAY ${formatUnits(gas, 18)}`);
if (bal < inv.amount) { console.error("Insufficient tUSD8 — top up via the faucet first."); process.exit(1); }

// 1) Simulate first — never broadcast on a failed simulation.
await invoicePay.payInvoice.staticCall(id, { from: wallet.address }).catch((e) => {
  // staticCall reverts if allowance is missing; that is expected pre-approve, not a failure.
  console.log("Pre-approve simulation note: " + (e?.reason || e?.shortMessage || e?.message || e));
});
if (allow < inv.amount) {
  console.log(`Approving ${formatUnits(inv.amount, TOKEN_DECIMALS)} tUSD8…`);
  const atx = await token.approve(INVOICE_PAY, inv.amount);
  console.log("approve tx " + atx.hash);
  await atx.wait();
  console.log("Approved.");
}
await invoicePay.payInvoice.staticCall(id, { from: wallet.address });
console.log("Simulation clean — payInvoice will succeed.");
if (dryRun) { console.log("--dry-run: stopping before broadcast."); process.exit(0); }

const tx = await invoicePay.payInvoice(id);
console.log("payInvoice tx " + tx.hash + " — " + EXPLORER + "/tx/" + tx.hash);
await tx.wait();
const after = await readPay.getInvoice(id);
console.log(`Done: invoice #${id} is now ${STATUS[Number(after.status)]}, paid by ${after.payer}.`);
