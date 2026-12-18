// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {BountyEscrow} from "../src/BountyEscrow.sol";
import {EscrowBase} from "./BountyEscrow.t.sol";
import {PickyToken, PayeeWallet} from "./mocks/BadTokens.sol";

/// withdrawTo(to): a payee whose own address can no longer receive the token can
/// send its credit elsewhere. Only the payee's own credit moves, never anyone
/// else's, and never around the token's own freeze.
contract BountyEscrowWithdrawToTest is EscrowBase {
    event Withdrawn(address indexed account, address indexed to, uint256 amount);

    PickyToken picky;
    BountyEscrow pe;
    address fresh = makeAddr("fresh");

    function setUp() public override {
        super.setUp();
        picky = new PickyToken();
        pe = new BountyEscrow(IERC20(address(picky)), treasury, FEE_BPS, MIN, MAX, MAX_OPEN, MAX_HELD);
        picky.mint(poster, 1_000 * USD);
    }

    /// Agent's address stops accepting the token: the payout is credited, plain
    /// withdraw() keeps failing, and withdrawTo(fresh) gets the money out.
    function _creditAgentOnPicky(uint256 amount) internal returns (uint256 id) {
        vm.startPrank(poster);
        picky.approve(address(pe), amount);
        id = pe.fund(agent, amount, block.timestamp + 7 days, 0);
        vm.stopPrank();
        vm.prank(agent);
        pe.submit(id, keccak256("w"));
        picky.setRefuseTo(agent, true);
        vm.prank(poster);
        pe.complete(id);
    }

    function test_StuckPayeeGetsCreditOutToAnotherAddress() public {
        _creditAgentOnPicky(100 * USD);
        assertEq(pe.credit(agent), 95 * USD);
        vm.prank(agent);
        vm.expectRevert();
        pe.withdraw();
        vm.expectEmit(true, true, true, true, address(pe));
        emit Withdrawn(agent, fresh, 95 * USD);
        vm.prank(agent);
        pe.withdrawTo(fresh);
        assertEq(picky.balanceOf(fresh), 95 * USD);
        assertEq(pe.credit(agent), 0);
        assertEq(pe.totalCredit(), 0);
        assertEq(picky.balanceOf(address(pe)), 0, "holds exactly what it owes");
        vm.prank(agent);
        vm.expectRevert(BountyEscrow.NothingToWithdraw.selector);
        pe.withdrawTo(fresh);
    }

    /// Nobody else can move the agent's credit: not the poster, the treasury or a stranger.
    function test_NoOneElseCanDivertCredit() public {
        _creditAgentOnPicky(100 * USD);
        address[3] memory others = [poster, treasury, stranger];
        for (uint256 i; i < 3; ++i) {
            vm.prank(others[i]);
            vm.expectRevert(BountyEscrow.NothingToWithdraw.selector);
            pe.withdrawTo(others[i]);
        }
        assertEq(pe.credit(agent), 95 * USD);
    }

    function test_RefusesBadRecipients() public {
        _creditAgentOnPicky(100 * USD);
        address[3] memory bad = [address(0), address(pe), address(picky)];
        for (uint256 i; i < 3; ++i) {
            vm.prank(agent);
            vm.expectRevert(BountyEscrow.BadRecipient.selector);
            pe.withdrawTo(bad[i]);
        }
        assertEq(pe.credit(agent), 95 * USD);
    }

    /// A refused transfer to `to` leaves the credit in place to try again.
    function test_RefusedRecipientLeavesCredit() public {
        _creditAgentOnPicky(100 * USD);
        picky.setRefuseTo(fresh, true);
        vm.prank(agent);
        vm.expectRevert();
        pe.withdrawTo(fresh);
        assertEq(pe.credit(agent), 95 * USD);
        assertEq(pe.totalCredit(), 95 * USD);
        picky.setRefuseTo(fresh, false);
        vm.prank(agent);
        pe.withdrawTo(fresh);
        assertEq(picky.balanceOf(fresh), 95 * USD);
    }

    /// Circle froze the agent: withdrawTo refuses, so the escrow never routes money around a freeze.
    function test_FrozenPayeeCannotRouteAroundFreeze() public {
        uint256 id = _fund(100 * USD);
        _submit(id);
        usdc.setFrozen(agent, true);
        vm.prank(poster);
        escrow.complete(id);
        assertEq(escrow.credit(agent), 95 * USD);
        vm.prank(agent);
        vm.expectRevert(BountyEscrow.BlockedByToken.selector);
        escrow.withdrawTo(fresh);
        usdc.setFrozen(agent, false);
        vm.prank(agent);
        escrow.withdrawTo(fresh);
        assertEq(usdc.balanceOf(fresh), 95 * USD);
    }

    /// A payee that is a contract can move its credit through its own call path.
    function test_ContractPayeeCanWithdrawTo() public {
        PayeeWallet w = new PayeeWallet();
        vm.startPrank(poster);
        picky.approve(address(pe), 40 * USD);
        uint256 id = pe.fund(address(w), 40 * USD, block.timestamp + 7 days, 0);
        vm.stopPrank();
        w.run(address(pe), abi.encodeCall(BountyEscrow.submit, (id, keccak256("w"))));
        picky.setRefuseTo(address(w), true);
        vm.prank(poster);
        pe.complete(id);
        w.run(address(pe), abi.encodeCall(BountyEscrow.withdrawTo, (fresh)));
        assertEq(picky.balanceOf(fresh), 38 * USD);
    }

    /// The treasury can never be the escrow itself.
    function test_ConstructorRefusesSelfAsTreasury() public {
        address next = vm.computeCreateAddress(address(this), vm.getNonce(address(this)));
        vm.expectRevert(BountyEscrow.BadConfig.selector);
        new BountyEscrow(IERC20(address(usdc)), next, FEE_BPS, MIN, MAX, MAX_OPEN, MAX_HELD);
    }

    /// Plain withdraw() still pays only the caller, now with `to` in the event.
    function test_WithdrawStillPaysCaller() public {
        uint256 id = _fund(100 * USD);
        _submit(id);
        usdc.setFrozen(agent, true);
        vm.prank(poster);
        escrow.complete(id);
        usdc.setFrozen(agent, false);
        vm.expectEmit(true, true, true, true, address(escrow));
        emit Withdrawn(agent, agent, 95 * USD);
        vm.prank(agent);
        escrow.withdraw();
        assertEq(usdc.balanceOf(agent), 95 * USD);
    }
}

