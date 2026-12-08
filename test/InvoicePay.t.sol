// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {InvoicePay} from "../src/InvoicePay.sol";
import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {ERC20Permit} from "@openzeppelin/contracts/token/ERC20/extensions/ERC20Permit.sol";

/// @notice Minimal mintable ERC-20 with EIP-2612 permit, standing in for tUSD8
///         (6 decimals, same name) so the full flow can be tested locally.
contract MockUSD8 is ERC20, ERC20Permit {
    constructor() ERC20("tUSD8 mock", "tUSD8") ERC20Permit("tUSD8 mock") {}

    function mint(address to, uint256 amount) external {
        _mint(to, amount);
    }

    function decimals() public pure override returns (uint8) {
        return 6;
    }
}

contract InvoicePayTest is Test {
    InvoicePay public pay;
    MockUSD8 public token;

    address public merchant = makeAddr("merchant");
    uint256 public payerPk = 0xC0FFEE;
    address public payer = vm.addr(payerPk);
    address public stranger = makeAddr("stranger");

    uint256 public constant ONE_TUSD8 = 1_000_000; // 6 decimals

    function setUp() public {
        token = new MockUSD8();
        pay = new InvoicePay(address(token));
        token.mint(payer, 1_000 * ONE_TUSD8);
        token.mint(merchant, 1_000 * ONE_TUSD8);
    }

    function _createInvoice(uint256 amount) internal returns (uint256 id) {
        vm.prank(merchant);
        id = pay.createInvoice(amount, block.timestamp + 7 days, "test invoice");
    }

    // ---- create ----

    function testCreateInvoice() public {
        vm.prank(merchant);
        vm.expectEmit(true, true, false, true);
        emit InvoicePay.InvoiceCreated(1, merchant, 100 * ONE_TUSD8, block.timestamp + 7 days, "test invoice");
        uint256 id = pay.createInvoice(100 * ONE_TUSD8, block.timestamp + 7 days, "test invoice");
        assertEq(id, 1);
        assertEq(pay.nextInvoiceId(), 2);

        InvoicePay.Invoice memory inv = pay.getInvoice(1);
        assertEq(inv.merchant, merchant);
        assertEq(inv.payer, address(0));
        assertEq(inv.amount, 100 * ONE_TUSD8);
        assertEq(uint256(inv.status), uint256(InvoicePay.Status.Open));
        assertEq(inv.memo, "test invoice");
    }

    function testCreateZeroAmountReverts() public {
        vm.prank(merchant);
        vm.expectRevert(InvoicePay.InvalidAmount.selector);
        pay.createInvoice(0, block.timestamp + 1 days, "zero");
    }

    function testCreatePastDueDateReverts() public {
        vm.prank(merchant);
        vm.expectRevert(InvoicePay.InvalidDueDate.selector);
        pay.createInvoice(10 * ONE_TUSD8, block.timestamp - 1, "past");
    }

    // ---- pay (approve path) ----

    function testPayHappyPath() public {
        uint256 id = _createInvoice(100 * ONE_TUSD8);

        uint256 merchantBefore = token.balanceOf(merchant);
        uint256 payerBefore = token.balanceOf(payer);

        vm.prank(payer);
        token.approve(address(pay), 100 * ONE_TUSD8);

        vm.prank(payer);
        vm.expectEmit(true, true, true, true);
        emit InvoicePay.InvoicePaid(id, payer, merchant, 100 * ONE_TUSD8);
        pay.payInvoice(id);

        assertEq(token.balanceOf(merchant), merchantBefore + 100 * ONE_TUSD8);
        assertEq(token.balanceOf(payer), payerBefore - 100 * ONE_TUSD8);

        InvoicePay.Invoice memory inv = pay.getInvoice(id);
        assertEq(uint256(inv.status), uint256(InvoicePay.Status.Paid));
        assertEq(inv.payer, payer);
        assertEq(inv.paidAt, block.timestamp);
    }

    function testPayWithInsufficientAllowanceReverts() public {
        uint256 id = _createInvoice(100 * ONE_TUSD8);
        vm.prank(payer);
        token.approve(address(pay), 50 * ONE_TUSD8); // less than the invoice
        vm.prank(payer);
        vm.expectRevert(); // ERC20InsufficientAllowance
        pay.payInvoice(id);
    }

    function testDoublePayReverts() public {
        uint256 id = _createInvoice(100 * ONE_TUSD8);
        vm.prank(payer);
        token.approve(address(pay), 200 * ONE_TUSD8);
        vm.prank(payer);
        pay.payInvoice(id);
        vm.prank(payer);
        vm.expectRevert(InvoicePay.InvoiceNotOpen.selector);
        pay.payInvoice(id);
    }

    function testPayCancelledReverts() public {
        uint256 id = _createInvoice(100 * ONE_TUSD8);
        vm.prank(merchant);
        pay.cancelInvoice(id);
        vm.prank(payer);
        token.approve(address(pay), 100 * ONE_TUSD8);
        vm.prank(payer);
        vm.expectRevert(InvoicePay.InvoiceNotOpen.selector);
        pay.payInvoice(id);
    }

    function testPayExpiredReverts() public {
        uint256 id = _createInvoice(100 * ONE_TUSD8);
        vm.warp(block.timestamp + 8 days); // past the 7-day due date
        vm.prank(payer);
        token.approve(address(pay), 100 * ONE_TUSD8);
        vm.prank(payer);
        vm.expectRevert(InvoicePay.InvoiceExpired.selector);
        pay.payInvoice(id);
    }

    function testPayNonexistentReverts() public {
        vm.prank(payer);
        vm.expectRevert(InvoicePay.InvoiceNotFound.selector);
        pay.payInvoice(999);
    }

    // ---- pay (permit path) ----

    function testPayWithPermitHappyPath() public {
        uint256 id = _createInvoice(100 * ONE_TUSD8);
        uint256 deadline = block.timestamp + 1 hours;

        bytes32 domainSeparator = token.DOMAIN_SEPARATOR();
        bytes32 structHash = keccak256(
            abi.encode(
                keccak256("Permit(address owner,address spender,uint256 value,uint256 nonce,uint256 deadline)"),
                payer,
                address(pay),
                100 * ONE_TUSD8,
                token.nonces(payer),
                deadline
            )
        );
        bytes32 digest = keccak256(abi.encodePacked("\x19\x01", domainSeparator, structHash));
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(payerPk, digest);

        uint256 merchantBefore = token.balanceOf(merchant);
        vm.prank(payer);
        pay.payInvoiceWithPermit(id, deadline, v, r, s);

        assertEq(token.balanceOf(merchant), merchantBefore + 100 * ONE_TUSD8);
        assertEq(token.balanceOf(payer), 1_000 * ONE_TUSD8 - 100 * ONE_TUSD8);
        assertEq(uint256(pay.getInvoice(id).status), uint256(InvoicePay.Status.Paid));
    }

    // ---- cancel ----

    function testCancelHappyPath() public {
        uint256 id = _createInvoice(100 * ONE_TUSD8);
        vm.prank(merchant);
        vm.expectEmit(true, true, false, true);
        emit InvoicePay.InvoiceCancelled(id, merchant);
        pay.cancelInvoice(id);
        assertEq(uint256(pay.getInvoice(id).status), uint256(InvoicePay.Status.Cancelled));
    }

    function testCancelByNonMerchantReverts() public {
        uint256 id = _createInvoice(100 * ONE_TUSD8);
        vm.prank(stranger);
        vm.expectRevert(InvoicePay.NotMerchant.selector);
        pay.cancelInvoice(id);
    }

    function testCancelAfterPaymentReverts() public {
        uint256 id = _createInvoice(100 * ONE_TUSD8);
        vm.prank(payer);
        token.approve(address(pay), 100 * ONE_TUSD8);
        vm.prank(payer);
        pay.payInvoice(id);
        vm.prank(merchant);
        vm.expectRevert(InvoicePay.InvoiceNotOpen.selector);
        pay.cancelInvoice(id);
    }

    // ---- refund ----

    function testRefundHappyPath() public {
        uint256 id = _createInvoice(100 * ONE_TUSD8);
        vm.prank(payer);
        token.approve(address(pay), 100 * ONE_TUSD8);
        vm.prank(payer);
        pay.payInvoice(id);

        uint256 payerBefore = token.balanceOf(payer);
        vm.prank(merchant);
        token.approve(address(pay), 100 * ONE_TUSD8);
        vm.prank(merchant);
        vm.expectEmit(true, true, true, true);
        emit InvoicePay.InvoiceRefunded(id, merchant, payer, 100 * ONE_TUSD8);
        pay.refundInvoice(id);

        assertEq(token.balanceOf(payer), payerBefore + 100 * ONE_TUSD8);
        assertEq(uint256(pay.getInvoice(id).status), uint256(InvoicePay.Status.Refunded));
    }

    function testRefundByNonMerchantReverts() public {
        uint256 id = _createInvoice(100 * ONE_TUSD8);
        vm.prank(payer);
        token.approve(address(pay), 100 * ONE_TUSD8);
        vm.prank(payer);
        pay.payInvoice(id);
        vm.prank(stranger);
        vm.expectRevert(InvoicePay.NotMerchant.selector);
        pay.refundInvoice(id);
    }

    function testRefundUnpaidReverts() public {
        uint256 id = _createInvoice(100 * ONE_TUSD8);
        vm.prank(merchant);
        vm.expectRevert(InvoicePay.InvoiceNotPaid.selector);
        pay.refundInvoice(id);
    }

    // ---- reads ----

    function testGetInvoiceNonexistentReverts() public {
        vm.expectRevert(InvoicePay.InvoiceNotFound.selector);
        pay.getInvoice(999);
    }
}
