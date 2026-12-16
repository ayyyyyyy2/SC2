// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {MusicEditions} from "../src/MusicEditions.sol";
import {IAccessControl} from "@openzeppelin/contracts/access/IAccessControl.sol";

contract MusicEditionsTest is Test {
    MusicEditions c;

    address admin = makeAddr("admin");
    address treasury = makeAddr("treasury");
    address backend = makeAddr("backend");
    address artist = makeAddr("artist");
    address fan = makeAddr("fan");
    address fan2 = makeAddr("fan2");

    uint128 constant PRICE = 0.01 ether;

    function setUp() public {
        c = new MusicEditions(admin, treasury);
        vm.startPrank(admin);
        c.grantRole(c.PUBLISHER_ROLE(), backend);
        c.grantRole(c.MINTER_ROLE(), backend);
        c.grantRole(c.REGISTRAR_ROLE(), backend);
        vm.stopPrank();
        vm.startPrank(backend);
        c.setRegistered(fan, true);
        c.setRegistered(fan2, true);
        vm.stopPrank();
        vm.deal(fan, 100 ether);
        vm.deal(fan2, 100 ether);
    }

    function _release(uint64 maxSupply) internal returns (uint256 id) {
        vm.prank(backend);
        id = c.createRelease(artist, PRICE, maxSupply, 500, "https://sc22.example/api/nft/metadata/1");
    }

    // 1. Only PUBLISHER_ROLE can create a release.
    function test_onlyPublisherCanCreateRelease() public {
        bytes32 role = c.PUBLISHER_ROLE();
        vm.expectRevert(
            abi.encodeWithSelector(IAccessControl.AccessControlUnauthorizedAccount.selector, fan, role)
        );
        vm.prank(fan);
        c.createRelease(artist, PRICE, 10, 500, "x");

        uint256 id = _release(10);
        assertEq(id, 1);
        (address a, uint128 p, uint64 max, uint64 minted, bool active,) = c.releases(id);
        assertEq(a, artist);
        assertEq(p, PRICE);
        assertEq(max, 10);
        assertEq(minted, 0);
        assertTrue(active);
    }

    // 2. buy() with the wrong value is rejected.
    function test_buyRejectsWrongValue() public {
        uint256 id = _release(10);
        vm.prank(fan);
        vm.expectRevert(bytes("wrong value"));
        c.buy{value: PRICE - 1}(id, 1);

        vm.prank(fan);
        vm.expectRevert(bytes("wrong value"));
        c.buy{value: PRICE}(id, 2);
    }

    // 3. Cannot buy beyond maxSupply.
    function test_cannotExceedMaxSupply() public {
        uint256 id = _release(2);
        vm.prank(fan);
        c.buy{value: PRICE * 2}(id, 2);
        vm.prank(fan2);
        vm.expectRevert(bytes("sold out"));
        c.buy{value: PRICE}(id, 1);

        vm.prank(backend);
        vm.expectRevert(bytes("sold out"));
        c.mintTo(fan2, id, 1);
    }

    // 4. 90/10 split lands on the right balances and withdraw() pays them out.
    function test_splitAndWithdraw() public {
        uint256 id = _release(0);
        vm.prank(fan);
        c.buy{value: PRICE}(id, 1);

        uint256 fee = (uint256(PRICE) * 1000) / 10_000;
        assertEq(c.balancesToWithdraw(treasury), fee);
        assertEq(c.balancesToWithdraw(artist), PRICE - fee);
        assertEq(c.balanceOf(fan, id), 1);

        uint256 before = artist.balance;
        vm.prank(artist);
        c.withdraw();
        assertEq(artist.balance - before, PRICE - fee);
        assertEq(c.balancesToWithdraw(artist), 0);

        vm.prank(artist);
        vm.expectRevert(bytes("nothing"));
        c.withdraw();

        vm.prank(treasury);
        c.withdraw();
        assertEq(treasury.balance, fee);
    }

    // 5. royaltyInfo returns the artist and the right percentage.
    function test_royaltyInfo() public {
        uint256 id = _release(0);
        (address receiver, uint256 amount) = c.royaltyInfo(id, 1 ether);
        assertEq(receiver, artist);
        assertEq(amount, 0.05 ether);
    }

    function test_mintToOnlyMinterAndInactiveBlocked() public {
        uint256 id = _release(0);
        vm.prank(fan);
        vm.expectRevert();
        c.mintTo(fan, id, 1);

        vm.prank(backend);
        c.mintTo(fan2, id, 1);
        assertEq(c.balanceOf(fan2, id), 1);

        vm.prank(backend);
        c.setActive(id, false);
        vm.prank(fan);
        vm.expectRevert(bytes("inactive"));
        c.buy{value: PRICE}(id, 1);
    }

    function test_resaleMovesAccess() public {
        uint256 id = _release(0);
        vm.prank(fan);
        c.buy{value: PRICE}(id, 1);
        vm.prank(fan);
        c.safeTransferFrom(fan, fan2, id, 1, "");
        assertEq(c.balanceOf(fan, id), 0);
        assertEq(c.balanceOf(fan2, id), 1);
    }

    function test_platformFeeCapped() public {
        vm.prank(admin);
        vm.expectRevert(bytes("fee too high"));
        c.setPlatformFee(2001);
    }

    // Fuzz: supply accounting never exceeds the cap and value must match exactly.
    function testFuzz_buy(uint64 maxSupply, uint64 amount) public {
        maxSupply = uint64(bound(maxSupply, 1, 1000));
        amount = uint64(bound(amount, 1, 1200));
        uint256 id = _release(maxSupply);
        uint256 value = uint256(PRICE) * amount;
        vm.deal(fan, value);
        vm.prank(fan);
        if (amount > maxSupply) {
            vm.expectRevert(bytes("sold out"));
            c.buy{value: value}(id, amount);
        } else {
            c.buy{value: value}(id, amount);
            (,,, uint64 minted,,) = c.releases(id);
            assertEq(minted, amount);
            assertEq(c.balancesToWithdraw(treasury) + c.balancesToWithdraw(artist), value);
        }
    }

    // --- platform-only transfers and resale escrow ------------------------

    function test_transferToUnregisteredWalletBlocked() public {
        uint256 id = _release(0);
        vm.prank(fan);
        c.buy{value: PRICE}(id, 1);
        vm.prank(fan);
        vm.expectRevert(bytes("recipient not registered"));
        c.safeTransferFrom(fan, address(0xBEEF), id, 1, "");
    }

    function test_listBuySplitsSellerRoyaltyFee() public {
        uint256 id = _release(0);
        vm.prank(fan);
        c.buy{value: PRICE}(id, 1);
        uint256 artistBefore = c.balancesToWithdraw(artist);
        vm.prank(fan);
        uint256 lid = c.list(id, 100 ether / 1000, 0); // 0.1 ETH
        assertEq(c.balanceOf(fan, id), 0);
        assertEq(c.balanceOf(address(c), id), 1);
        vm.prank(fan2);
        c.buyListing{value: 0.1 ether}(lid);
        assertEq(c.balanceOf(fan2, id), 1);
        assertEq(c.balancesToWithdraw(fan), 0.0925 ether);
        assertEq(c.balancesToWithdraw(artist) - artistBefore, 0.005 ether);
    }

    function test_cancelReturnsCopy() public {
        uint256 id = _release(0);
        vm.prank(fan);
        c.buy{value: PRICE}(id, 1);
        vm.prank(fan);
        uint256 lid = c.list(id, 1 ether, 0);
        vm.prank(fan2);
        vm.expectRevert(bytes("not seller"));
        c.cancelListing(lid);
        vm.prank(fan);
        c.cancelListing(lid);
        assertEq(c.balanceOf(fan, id), 1);
    }

    function test_expiredListingCannotBeBought() public {
        uint256 id = _release(0);
        vm.prank(fan);
        c.buy{value: PRICE}(id, 1);
        vm.prank(fan);
        uint256 lid = c.list(id, 1 ether, uint64(block.timestamp + 1 days));
        vm.warp(block.timestamp + 2 days);
        vm.prank(fan2);
        vm.expectRevert(bytes("expired"));
        c.buyListing{value: 1 ether}(lid);
    }
}
