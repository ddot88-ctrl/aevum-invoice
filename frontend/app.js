// Aevum Invoices — frontend logic (Aevum Testnet, chain 44005).
// Static site, no build step. Ethers v6 loaded from jsDelivr (official browser bundle).
import {
  BrowserProvider, Contract, JsonRpcProvider, Signature,
  formatUnits, parseUnits,
} from "https://cdn.jsdelivr.net/npm/ethers@6.13.5/dist/ethers.min.js";

const CHAIN_ID = 44005;
const CHAIN_ID_HEX = "0xABE5";
const RPC_URL = "https://rpc-test.qday.info";
const EXPLORER = "https://explorer-test.qday.info";
const TOKEN = "0x456569838f1d43009A91ebA4263147Afd7233483"; // tUSD8, 6 decimals
const INVOICE_PAY = "0x221936F24484f09c912CF534c4f1Ad3dfd0d31B2";
const TOKEN_DECIMALS = 6;
const STATUS = ["Open", "Paid", "Cancelled", "Refunded"];

const INVOICE_ABI = [
  "function createInvoice(uint256 amount, uint256 dueDate, string memo) returns (uint256 id)",
  "function payInvoice(uint256 id)",
  "function payInvoiceWithPermit(uint256 id, uint256 deadline, uint8 v, bytes32 r, bytes32 s)",
  "function cancelInvoice(uint256 id)",
  "function refundInvoice(uint256 id)",
  "function getInvoice(uint256 id) view returns (tuple(uint256 id, address merchant, address payer, uint256 amount, uint256 dueDate, uint256 createdAt, uint256 paidAt, uint8 status, string memo))",
  "function nextInvoiceId() view returns (uint256)",
  "function token() view returns (address)",
  "event InvoiceCreated(uint256 indexed id, address indexed merchant, uint256 amount, uint256 dueDate, string memo)",
  "event InvoicePaid(uint256 indexed id, address indexed payer, address indexed merchant, uint256 amount)",
];
const ERC20_ABI = [
  "function balanceOf(address) view returns (uint256)",
  "function allowance(address owner, address spender) view returns (uint256)",
  "function approve(address spender, uint256 amount) returns (bool)",
  "function decimals() view returns (uint8)",
  "function name() view returns (string)",
  "function nonces(address) view returns (uint256)",
];

const $ = (id) => document.getElementById(id);
const logEl = $("log");
function log(msg) {
  logEl.textContent += msg + "\n";
  logEl.scrollTop = logEl.scrollHeight;
}
const short = (a) => (a ? a.slice(0, 6) + "…" + a.slice(-4) : "—");
const txLink = (h) => `${EXPLORER}/tx/${h}`;
const fmtDate = (ts) => new Date(Number(ts) * 1000).toLocaleString();

let provider; // read-only JSON-RPC provider for lookups
let browserProvider; // wallet provider (after connect)
let signer;
let account;
let readContract; // InvoicePay via public RPC (no wallet needed)
let tokenRead;

async function initReadOnly() {
  provider = new JsonRpcProvider(RPC_URL, CHAIN_ID);
  readContract = new Contract(INVOICE_PAY, INVOICE_ABI, provider);
  tokenRead = new Contract(TOKEN, ERC20_ABI, provider);
  try {
    const id = await provider.getNetwork().then((n) => n.chainId);
    $("netStatus").textContent = Number(id) === CHAIN_ID
      ? "● Aevum Testnet live (chain 44005)"
      : `⚠ RPC returned chain ${id}, expected 44005`;
    $("netStatus").className = Number(id) === CHAIN_ID ? "ok" : "warn";
  } catch (e) {
    $("netStatus").textContent = "⚠ RPC unreachable — check your connection, then refresh.";
    $("netStatus").className = "warn";
    log("RPC check failed: " + (e?.message || e));
  }
  refreshRecent();
}

function invoiceHtml(inv, who) {
  const status = STATUS[Number(inv.status)] || "?";
  const expired = status === "Open" && Date.now() / 1000 > Number(inv.dueDate);
  const isMerchant = who && inv.merchant.toLowerCase() === who.toLowerCase();
  return `<div class="inv">
    <div class="row between"><strong>Invoice #${inv.id}</strong><span class="pill ${status}">${status}${expired ? " · expired" : ""}</span></div>
    <dl class="kv" style="margin-top:8px">
      <dt>Amount</dt><dd><strong>${formatUnits(inv.amount, TOKEN_DECIMALS)} tUSD8</strong></dd>
      <dt>Merchant</dt><dd class="mono">${short(inv.merchant)}${isMerchant ? " (you)" : ""}</dd>
      <dt>Payer</dt><dd class="mono">${inv.payer === "0x0000000000000000000000000000000000000000" ? "—" : short(inv.payer)}</dd>
      <dt>Due</dt><dd>${fmtDate(inv.dueDate)}</dd>
      <dt>Created</dt><dd>${fmtDate(inv.createdAt)}</dd>
      <dt>Memo</dt><dd>${escapeHtml(inv.memo) || "—"}</dd>
    </dl>
    <div class="row" style="margin-top:10px">
      ${status === "Open" && !expired ? `
        <button class="btn primary" data-pay="${inv.id}">Pay (approve + pay)</button>
        <button class="btn" data-permit="${inv.id}">Pay with permit (1 tx)</button>` : ""}
      ${status === "Open" && isMerchant ? `<button class="btn" data-cancel="${inv.id}">Cancel</button>` : ""}
      ${status === "Paid" && isMerchant ? `<button class="btn" data-refund="${inv.id}">Refund in full</button>` : ""}
      <a href="${EXPLORER}/address/${INVOICE_PAY}#read-contract" target="_blank" rel="noopener">View on explorer</a>
    </div>
  </div>`;
}
function escapeHtml(s) {
  return String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}

async function refreshBalances() {
  if (!account) return;
  try {
    const [gas, tok, allow] = await Promise.all([
      provider.getBalance(account),
      tokenRead.balanceOf(account),
      tokenRead.allowance(account, INVOICE_PAY),
    ]);
    $("gasBal").textContent = formatUnits(gas, 18) + " tQDAY";
    $("tokenBal").textContent = formatUnits(tok, TOKEN_DECIMALS) + " tUSD8";
    $("tokenAllow").textContent = formatUnits(allow, TOKEN_DECIMALS) + " tUSD8";
  } catch (e) { log("Balance refresh failed: " + (e?.message || e)); }
}

async function ensureChain() {
  if (!window.ethereum) throw new Error("No wallet found — open this page in MetaMask.");
  const current = await browserProvider.send("eth_chainId", []);
  if (parseInt(current, 16) === CHAIN_ID) return;
  try {
    await browserProvider.send("wallet_switchEthereumChain", [{ chainId: CHAIN_ID_HEX }]);
  } catch (e) {
    if (e?.code === 4902) {
      await browserProvider.send("wallet_addEthereumChain", [{
        chainId: CHAIN_ID_HEX, chainName: "Aevum Testnet",
        rpcUrls: [RPC_URL], blockExplorerUrls: [EXPLORER],
        nativeCurrency: { name: "QDAY", symbol: "tQDAY", decimals: 18 },
      }]);
    } else throw e;
  }
}

async function connect() {
  if (!window.ethereum) { alert("No wallet found. Open this page in MetaMask."); return; }
  browserProvider = new BrowserProvider(window.ethereum);
  await ensureChain();
  await browserProvider.send("eth_requestAccounts", []);
  signer = await browserProvider.getSigner();
  account = await signer.getAddress();
  $("walletInfo").innerHTML = `Connected: <span class="mono">${short(account)}</span> on Aevum Testnet (44005).`;
  $("balances").classList.remove("hidden");
  $("connectBtn").textContent = "Connected ✓";
  $("connectBtn").disabled = true;
  $("chainWarn").classList.add("hidden");
  log("Connected " + account);
  refreshBalances();
  window.ethereum.on("accountsChanged", () => location.reload());
  window.ethereum.on("chainChanged", () => location.reload());
}

async function writeContract() {
  if (!signer) { await connect(); }
  await ensureChain();
  return new Contract(INVOICE_PAY, INVOICE_ABI, signer);
}

async function lookup(id) {
  const box = $("invoiceBox");
  box.classList.remove("hidden");
  box.innerHTML = "<p class='muted'>Loading…</p>";
  try {
    const inv = await readContract.getInvoice(id);
    box.innerHTML = invoiceHtml(inv, account);
    log(`Loaded invoice #${id} (${STATUS[Number(inv.status)]})`);
  } catch (e) {
    box.innerHTML = `<p class="bad">Invoice #${escapeHtml(id)} not found.${e?.reason ? " " + escapeHtml(e.reason) : ""}</p>`;
    log("Lookup failed: " + (e?.message || e));
  }
}

async function refreshRecent() {
  const list = $("recentList");
  try {
    const next = Number(await readContract.nextInvoiceId());
    if (next <= 1) { list.innerHTML = "<p class='muted'>No invoices yet — create the first one above.</p>"; return; }
    const from = Math.max(1, next - 5);
    const rows = [];
    for (let id = next - 1; id >= from; id--) {
      try { rows.push(await readContract.getInvoice(id)); } catch { /* skip gaps */ }
    }
    list.innerHTML = rows.map((inv) => invoiceHtml(inv, account)).join("") || "<p class='muted'>Nothing found.</p>";
  } catch (e) {
    list.innerHTML = "<p class='bad'>Could not load recent invoices (RPC unreachable?).</p>";
    log("Recent list failed: " + (e?.message || e));
  }
}

async function createInvoice() {
  const amountStr = $("amount").value.trim();
  const hours = Number($("dueHours").value);
  const memo = $("memo").value.trim();
  const msg = $("createMsg");
  if (!amountStr || Number(amountStr) <= 0) { msg.textContent = "Enter an amount greater than 0."; return; }
  if (!hours || hours < 1) { msg.textContent = "Due-in must be at least 1 hour."; return; }
  msg.textContent = "Waiting for wallet confirmation…";
  try {
    const c = await writeContract();
    const amount = parseUnits(amountStr, TOKEN_DECIMALS);
    const dueDate = BigInt(Math.floor(Date.now() / 1000) + hours * 3600);
    const tx = await c.createInvoice(amount, dueDate, memo);
    msg.innerHTML = `Sent — <a href="${txLink(tx.hash)}" target="_blank" rel="noopener">view tx</a>. Waiting for confirmation…`;
    log("createInvoice tx " + tx.hash);
    const rc = await tx.wait();
    const created = rc.logs.map((l) => { try { return c.interface.parseLog(l); } catch { return null; } }).find((p) => p?.name === "InvoiceCreated");
    const id = created?.args?.id;
    msg.innerHTML = id !== undefined
      ? `✅ Invoice <strong>#${id}</strong> created — <a href="${txLink(tx.hash)}" target="_blank" rel="noopener">view tx</a>`
      : `✅ Invoice created — <a href="${txLink(tx.hash)}" target="_blank" rel="noopener">view tx</a>`;
    log("Invoice created" + (id !== undefined ? " #" + id : ""));
    refreshRecent();
  } catch (e) {
    msg.textContent = "Failed: " + (e?.reason || e?.message || e);
    log("createInvoice failed: " + (e?.message || e));
  }
}

async function payInvoice(id, usePermit) {
  try {
    const c = await writeContract();
    const inv = await readContract.getInvoice(id);
    if (STATUS[Number(inv.status)] !== "Open") { alert("Invoice is not open."); return; }
    if (Date.now() / 1000 > Number(inv.dueDate)) { alert("Invoice is expired."); return; }
    const token = new Contract(TOKEN, ERC20_ABI, signer);
    if (usePermit) {
      const [name, nonce] = await Promise.all([tokenRead.name(), tokenRead.nonces(account)]);
      const deadline = BigInt(Math.floor(Date.now() / 1000) + 3600);
      const domain = { name, version: "1", chainId: CHAIN_ID, verifyingContract: TOKEN };
      const types = { Permit: [
        { name: "owner", type: "address" }, { name: "spender", type: "address" },
        { name: "value", type: "uint256" }, { name: "nonce", type: "uint256" },
        { name: "deadline", type: "uint256" },
      ] };
      const message = { owner: account, spender: INVOICE_PAY, value: inv.amount, nonce, deadline };
      log("Signing permit… (no gas, off-chain signature)");
      const sig = await signer.signTypedData(domain, types, message);
      const { v, r, s } = Signature.from(sig);
      const tx = await c.payInvoiceWithPermit(id, deadline, v, r, s);
      log("payInvoiceWithPermit tx " + tx.hash);
      await tx.wait();
      alert(`✅ Invoice #${id} paid via permit.\nTx: ${tx.hash}`);
    } else {
      const allow = await tokenRead.allowance(account, INVOICE_PAY);
      if (allow < inv.amount) {
        log("Approving " + formatUnits(inv.amount, TOKEN_DECIMALS) + " tUSD8…");
        const atx = await token.approve(INVOICE_PAY, inv.amount);
        await atx.wait();
        log("Approved.");
      }
      const tx = await c.payInvoice(id);
      log("payInvoice tx " + tx.hash);
      await tx.wait();
      alert(`✅ Invoice #${id} paid.\nTx: ${tx.hash}`);
    }
    refreshBalances();
    lookup(id);
    refreshRecent();
  } catch (e) {
    alert("Payment failed: " + (e?.reason || e?.message || e));
    log("pay failed: " + (e?.message || e));
  }
}

async function cancelOrRefund(id, kind) {
  try {
    const c = await writeContract();
    const tx = kind === "cancel" ? await c.cancelInvoice(id) : await c.refundInvoice(id);
    log(`${kind} tx ` + tx.hash);
    await tx.wait();
    alert(`✅ Invoice #${id} ${kind === "cancel" ? "cancelled" : "refunded"}.`);
    lookup(id);
    refreshRecent();
  } catch (e) {
    alert("Failed: " + (e?.reason || e?.message || e));
    log(kind + " failed: " + (e?.message || e));
  }
}

$("connectBtn").addEventListener("click", () => connect().catch((e) => alert("Connect failed: " + (e?.message || e))));
$("createBtn").addEventListener("click", () => createInvoice());
$("lookupBtn").addEventListener("click", () => { const id = $("lookupId").value.trim(); if (id) lookup(id); });
$("refreshBtn").addEventListener("click", () => refreshRecent());
document.addEventListener("click", (e) => {
  const t = e.target.closest("[data-pay],[data-permit],[data-cancel],[data-refund]");
  if (!t) return;
  if (t.dataset.pay) payInvoice(t.dataset.pay, false);
  else if (t.dataset.permit) payInvoice(t.dataset.permit, true);
  else if (t.dataset.cancel) { if (confirm("Cancel this invoice? It cannot be reopened.")) cancelOrRefund(t.dataset.cancel, "cancel"); }
  else if (t.dataset.refund) { if (confirm("Refund this invoice in full to the payer?")) cancelOrRefund(t.dataset.refund, "refund"); }
});

initReadOnly();
