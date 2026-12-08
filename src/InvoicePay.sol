// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {IERC20Permit} from "@openzeppelin/contracts/token/ERC20/extensions/IERC20Permit.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";

/// @title InvoicePay — simple stablecoin invoice payments on Aevum Testnet
/// @notice Merchants create invoices denominated in tUSD8 (6 decimals).
///         Payers settle by approve + pay, or in one step via EIP-2612 permit.
///         Funds move directly payer -> merchant; the contract never holds funds.
///         No admin, no owner, no backdoors — only the merchant of an invoice
///         can cancel it (while unpaid) or refund it (after payment).
contract InvoicePay is ReentrancyGuard {
    using SafeERC20 for IERC20;

    /// @notice The stablecoin used for settlement (tUSD8 on Aevum Testnet).
    IERC20 public immutable token;

    enum Status {
        Open,
        Paid,
        Cancelled,
        Refunded
    }

    struct Invoice {
        uint256 id;
        address merchant;
        address payer; // address(0) until paid
        uint256 amount; // tUSD8 base units (6 decimals)
        uint256 dueDate;
        uint256 createdAt;
        uint256 paidAt; // 0 until paid
        Status status;
        string memo;
    }

    uint256 public nextInvoiceId = 1;
    mapping(uint256 => Invoice) private _invoices;

    event InvoiceCreated(
        uint256 indexed id, address indexed merchant, uint256 amount, uint256 dueDate, string memo
    );
    event InvoicePaid(
        uint256 indexed id, address indexed payer, address indexed merchant, uint256 amount
    );
    event InvoiceCancelled(uint256 indexed id, address indexed merchant);
    event InvoiceRefunded(
        uint256 indexed id, address indexed merchant, address indexed payer, uint256 amount
    );

    error InvalidAmount();
    error InvalidDueDate();
    error InvoiceNotFound();
    error InvoiceNotOpen();
    error InvoiceNotPaid();
    error InvoiceExpired();
    error NotMerchant();

    constructor(address token_) {
        require(token_ != address(0), "token is zero address");
        token = IERC20(token_);
    }

    /// @notice Create an invoice. Returns the new invoice id (starts at 1).
    function createInvoice(uint256 amount, uint256 dueDate, string calldata memo)
        external
        returns (uint256 id)
    {
        if (amount == 0) revert InvalidAmount();
        if (dueDate <= block.timestamp) revert InvalidDueDate();

        id = nextInvoiceId++;
        _invoices[id] = Invoice({
            id: id,
            merchant: msg.sender,
            payer: address(0),
            amount: amount,
            dueDate: dueDate,
            createdAt: block.timestamp,
            paidAt: 0,
            status: Status.Open,
            memo: memo
        });
        emit InvoiceCreated(id, msg.sender, amount, dueDate, memo);
    }

    /// @notice Pay an open invoice. Payer must have approved this contract
    ///         for at least the invoice amount beforehand.
    function payInvoice(uint256 id) external nonReentrant {
        _pay(id, msg.sender);
    }

    /// @notice Pay an open invoice in one step: approve via EIP-2612 permit
    ///         and settle in the same transaction. Reverts if the token does
    ///         not support permit().
    function payInvoiceWithPermit(uint256 id, uint256 deadline, uint8 v, bytes32 r, bytes32 s)
        external
        nonReentrant
    {
        Invoice storage inv = _openInvoice(id);
        if (block.timestamp > inv.dueDate) revert InvoiceExpired();
        IERC20Permit(address(token)).permit(msg.sender, address(this), inv.amount, deadline, v, r, s);
        _settle(inv, msg.sender);
    }

    /// @notice Merchant cancels their own invoice. Only while it is unpaid.
    function cancelInvoice(uint256 id) external {
        Invoice storage inv = _invoices[id];
        if (inv.id == 0) revert InvoiceNotFound();
        if (inv.merchant != msg.sender) revert NotMerchant();
        if (inv.status != Status.Open) revert InvoiceNotOpen();
        inv.status = Status.Cancelled;
        emit InvoiceCancelled(id, msg.sender);
    }

    /// @notice Merchant refunds a paid invoice in full. The merchant must have
    ///         approved this contract for the invoice amount beforehand.
    ///         Refund is only possible after payment, never for unpaid invoices.
    function refundInvoice(uint256 id) external nonReentrant {
        Invoice storage inv = _invoices[id];
        if (inv.id == 0) revert InvoiceNotFound();
        if (inv.merchant != msg.sender) revert NotMerchant();
        if (inv.status != Status.Paid) revert InvoiceNotPaid();
        inv.status = Status.Refunded;
        token.safeTransferFrom(msg.sender, inv.payer, inv.amount);
        emit InvoiceRefunded(id, msg.sender, inv.payer, inv.amount);
    }

    /// @notice Read one invoice by id.
    function getInvoice(uint256 id) external view returns (Invoice memory) {
        Invoice memory inv = _invoices[id];
        if (inv.id == 0) revert InvoiceNotFound();
        return inv;
    }

    function _openInvoice(uint256 id) internal view returns (Invoice storage inv) {
        inv = _invoices[id];
        if (inv.id == 0) revert InvoiceNotFound();
        if (inv.status != Status.Open) revert InvoiceNotOpen();
    }

    function _pay(uint256 id, address payer) internal {
        Invoice storage inv = _openInvoice(id);
        if (block.timestamp > inv.dueDate) revert InvoiceExpired();
        _settle(inv, payer);
    }

    /// @dev `payer` is always msg.sender in both call paths (payInvoice and
    ///      payInvoiceWithPermit), so this transferFrom is never arbitrary.
    function _settle(Invoice storage inv, address payer) internal {
        token.safeTransferFrom(payer, inv.merchant, inv.amount);
        inv.status = Status.Paid;
        inv.payer = payer;
        inv.paidAt = block.timestamp;
        emit InvoicePaid(inv.id, payer, inv.merchant, inv.amount);
    }
}
