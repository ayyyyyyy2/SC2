// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {ERC1155} from "@openzeppelin/contracts/token/ERC1155/ERC1155.sol";
import {ERC2981} from "@openzeppelin/contracts/token/common/ERC2981.sol";
import {AccessControl} from "@openzeppelin/contracts/access/AccessControl.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";

/// @title MusicEditions
/// @notice One ERC-1155 contract for every SC22 release. Each single or album is
///         one token id with a price and an optional supply cap. Holding a token
///         unlocks the full stream on the platform; ERC-2981 carries the artist's
///         royalty for secondary markets.
///
///         Copies can only move between wallets registered on the platform
///         (REGISTRAR_ROLE). Resale runs through the built-in escrow market:
///         list() locks one copy in this contract, buyListing() pays seller,
///         artist royalty and platform fee, cancelListing() returns the copy.
contract MusicEditions is ERC1155, ERC2981, AccessControl, ReentrancyGuard {
    bytes32 public constant PUBLISHER_ROLE = keccak256("PUBLISHER_ROLE");
    bytes32 public constant MINTER_ROLE = keccak256("MINTER_ROLE");
    bytes32 public constant REGISTRAR_ROLE = keccak256("REGISTRAR_ROLE");

    uint16 public constant MAX_PLATFORM_FEE_BPS = 2000; // 20% hard cap
    uint16 public constant MAX_RESALE_FEE_BPS = 1000; // 10% hard cap
    uint96 public constant MAX_ROYALTY_BPS = 1000; // 10% hard cap: royalty + resale fee stay below the price

    struct Release {
        address artist;
        uint128 price; // price in wei for buy(); card sales go through mintTo()
        uint64 maxSupply; // 0 = unlimited
        uint64 minted;
        bool active;
        string uri; // metadata JSON (ERC-1155 metadata standard)
    }

    uint256 public nextId = 1;
    uint16 public platformFeeBps = 1000; // 10%
    address public treasury;
    mapping(uint256 => Release) public releases;
    mapping(address => uint256) public balancesToWithdraw;

    // --- platform-only transfers -------------------------------------------
    bool public transfersRestricted = true;
    mapping(address => bool) public registered;

    // --- resale escrow -----------------------------------------------------
    struct Listing {
        address seller;
        uint256 id;
        uint128 price; // wei; 0 = card-only listing (settled by the platform)
        uint64 expiresAt; // unix seconds, 0 = no expiry
        bool active;
    }

    uint16 public resaleFeeBps = 250; // 2.5%
    uint256 public nextListingId = 1;
    mapping(uint256 => Listing) public listings;

    event ReleaseCreated(uint256 indexed id, address indexed artist, uint256 price, uint256 maxSupply);
    event Purchased(uint256 indexed id, address indexed buyer, uint256 amount);
    event ReleaseActiveChanged(uint256 indexed id, bool active);
    event Withdrawn(address indexed account, uint256 amount);
    event PlatformFeeChanged(uint16 feeBps);
    event TreasuryChanged(address treasury);
    event Registered(address indexed account, bool registered);
    event TransfersRestrictedChanged(bool restricted);
    event ResaleFeeChanged(uint16 feeBps);
    event Listed(uint256 indexed listingId, uint256 indexed id, address indexed seller, uint256 price, uint64 expiresAt);
    event ListingCancelled(uint256 indexed listingId);
    event ListingSold(
        uint256 indexed listingId,
        address indexed buyer,
        uint256 price,
        uint256 sellerAmount,
        uint256 royaltyAmount,
        uint256 feeAmount
    );

    constructor(address admin, address _treasury) ERC1155("") {
        require(admin != address(0) && _treasury != address(0), "zero address");
        _grantRole(DEFAULT_ADMIN_ROLE, admin);
        treasury = _treasury;
    }

    function createRelease(
        address artist,
        uint128 price,
        uint64 maxSupply,
        uint96 royaltyBps,
        string calldata tokenUri
    ) external onlyRole(PUBLISHER_ROLE) returns (uint256 id) {
        require(artist != address(0), "zero artist");
        require(price > 0, "zero price");
        require(royaltyBps <= MAX_ROYALTY_BPS, "royalty too high");
        id = nextId++;
        releases[id] = Release(artist, price, maxSupply, 0, true, tokenUri);
        _setTokenRoyalty(id, artist, royaltyBps); // e.g. 500 = 5%
        emit ReleaseCreated(id, artist, price, maxSupply);
        emit URI(tokenUri, id);
    }

    function buy(uint256 id, uint64 amount) external payable nonReentrant {
        Release storage r = releases[id];
        require(r.active, "inactive");
        require(amount > 0, "zero amount");
        require(msg.value == uint256(r.price) * amount, "wrong value");
        _consume(r, amount);
        uint256 fee = (msg.value * platformFeeBps) / 10_000;
        balancesToWithdraw[treasury] += fee;
        balancesToWithdraw[r.artist] += msg.value - fee;
        _mint(msg.sender, id, amount, "");
        emit Purchased(id, msg.sender, amount);
    }

    /// @notice After a card payment the backend mints to the buyer's wallet.
    function mintTo(address to, uint256 id, uint64 amount) external onlyRole(MINTER_ROLE) {
        Release storage r = releases[id];
        require(r.active, "inactive");
        require(amount > 0, "zero amount");
        _consume(r, amount);
        _mint(to, id, amount, "");
        emit Purchased(id, to, amount);
    }

    /// @notice Pull payment: artists and the treasury withdraw their own balance.
    function withdraw() external {
        withdrawTo(payable(msg.sender));
    }

    /// @notice Withdraw your own balance to another address, e.g. when your wallet is a
    ///         contract that cannot receive ETH.
    function withdrawTo(address payable to) public nonReentrant {
        require(to != address(0), "zero address");
        uint256 amt = balancesToWithdraw[msg.sender];
        require(amt > 0, "nothing");
        balancesToWithdraw[msg.sender] = 0;
        (bool ok,) = to.call{value: amt}("");
        require(ok, "transfer failed");
        emit Withdrawn(msg.sender, amt);
    }

    function setActive(uint256 id, bool active) external onlyRole(PUBLISHER_ROLE) {
        require(releases[id].artist != address(0), "unknown id");
        releases[id].active = active;
        emit ReleaseActiveChanged(id, active);
    }

    function setPlatformFee(uint16 feeBps) external onlyRole(DEFAULT_ADMIN_ROLE) {
        require(feeBps <= MAX_PLATFORM_FEE_BPS, "fee too high");
        platformFeeBps = feeBps;
        emit PlatformFeeChanged(feeBps);
    }

    function setTreasury(address _treasury) external onlyRole(DEFAULT_ADMIN_ROLE) {
        require(_treasury != address(0), "zero address");
        treasury = _treasury;
        emit TreasuryChanged(_treasury);
    }

    // --- registration ------------------------------------------------------

    function setRegistered(address account, bool value) external onlyRole(REGISTRAR_ROLE) {
        require(account != address(0), "zero address");
        registered[account] = value;
        emit Registered(account, value);
    }

    function setTransfersRestricted(bool value) external onlyRole(DEFAULT_ADMIN_ROLE) {
        transfersRestricted = value;
        emit TransfersRestrictedChanged(value);
    }

    // --- resale market -----------------------------------------------------

    /// @notice Lock one copy in escrow and offer it for `price` wei.
    function list(uint256 id, uint128 price, uint64 expiresAt) external returns (uint256 listingId) {
        require(releases[id].artist != address(0), "unknown id");
        require(expiresAt == 0 || expiresAt > block.timestamp, "expired");
        listingId = nextListingId++;
        listings[listingId] = Listing(msg.sender, id, price, expiresAt, true);
        _update(msg.sender, address(this), _single(id), _single(1));
        emit Listed(listingId, id, msg.sender, price, expiresAt);
    }

    /// @notice Seller takes the copy back. Anyone may return it once the offer expired.
    function cancelListing(uint256 listingId) external {
        Listing storage l = listings[listingId];
        require(l.active, "not active");
        require(
            msg.sender == l.seller || (l.expiresAt != 0 && block.timestamp >= l.expiresAt)
                || hasRole(MINTER_ROLE, msg.sender),
            "not seller"
        );
        l.active = false;
        // A copy always goes back to its seller, even if their wallet was unregistered
        // meanwhile – otherwise it would be stuck in escrow forever.
        ERC1155._update(address(this), l.seller, _single(l.id), _single(1));
        emit ListingCancelled(listingId);
    }

    /// @notice Buy a listed copy with ETH: seller, artist royalty and platform fee are credited.
    function buyListing(uint256 listingId) external payable nonReentrant {
        Listing storage l = listings[listingId];
        require(l.active, "not active");
        require(l.expiresAt == 0 || block.timestamp < l.expiresAt, "expired");
        require(l.price > 0, "card only");
        require(msg.value == l.price, "wrong value");
        require(msg.sender != l.seller, "own listing");
        l.active = false;
        (address artist, uint256 royalty) = royaltyInfo(l.id, msg.value);
        uint256 fee = (msg.value * resaleFeeBps) / 10_000;
        uint256 sellerAmount = msg.value - royalty - fee;
        balancesToWithdraw[artist] += royalty;
        balancesToWithdraw[treasury] += fee;
        balancesToWithdraw[l.seller] += sellerAmount;
        _update(address(this), msg.sender, _single(l.id), _single(1));
        emit ListingSold(listingId, msg.sender, msg.value, sellerAmount, royalty, fee);
    }

    /// @notice Card purchase of a listing: the platform collected the money off-chain
    ///         and pays the seller and artist itself; here it only delivers the copy.
    function settleListing(uint256 listingId, address buyer) external onlyRole(MINTER_ROLE) {
        Listing storage l = listings[listingId];
        require(l.active, "not active");
        require(l.expiresAt == 0 || block.timestamp < l.expiresAt, "expired");
        require(buyer != l.seller, "own listing");
        l.active = false;
        _update(address(this), buyer, _single(l.id), _single(1));
        emit ListingSold(listingId, buyer, 0, 0, 0, 0);
    }

    function setResaleFee(uint16 feeBps) external onlyRole(DEFAULT_ADMIN_ROLE) {
        require(feeBps <= MAX_RESALE_FEE_BPS, "fee too high");
        resaleFeeBps = feeBps;
        emit ResaleFeeChanged(feeBps);
    }

    function uri(uint256 id) public view override returns (string memory) {
        return releases[id].uri;
    }

    function _consume(Release storage r, uint64 amount) private {
        require(r.maxSupply == 0 || r.minted + amount <= r.maxSupply, "sold out");
        r.minted += amount;
    }

    /// @dev Every copy must stay inside the platform: new owners need a registered wallet.
    ///      The escrow (this contract) and burns are always allowed.
    function _update(address from, address to, uint256[] memory ids, uint256[] memory values) internal override {
        if (transfersRestricted && to != address(0) && to != address(this)) {
            require(registered[to], "recipient not registered");
        }
        super._update(from, to, ids, values);
    }

    function _single(uint256 v) private pure returns (uint256[] memory a) {
        a = new uint256[](1);
        a[0] = v;
    }

    function supportsInterface(bytes4 i) public view override(ERC1155, ERC2981, AccessControl) returns (bool) {
        return super.supportsInterface(i);
    }
}
