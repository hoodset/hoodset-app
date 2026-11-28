// SPDX-License-Identifier: MIT
pragma solidity 0.8.39;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";
import {CanonicalAssets} from "./CanonicalAssets.sol";
import {HoodsetBasketRouter, IExistingVault} from "./HoodsetBasketRouter.sol";

interface IBasketOrderStock { function oraclePaused() external view returns (bool); }

/// @notice One full-budget limit purchase of an existing HOODSET basket.
/// @dev No admin, upgrade, arbitrary target or sweep. Shares and new component refunds
///      go directly to the order owner. This ledger is separate from Ladder/API credits.
contract HoodsetBasketOrders is ReentrancyGuard {
    using SafeERC20 for IERC20;
    IERC20 public constant USDG = IERC20(0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168);
    IERC20 public constant HSET = IERC20(0x2c94879c2B482d1838ccce3Cd00FFD96A82FbcB8);
    address public constant ROUTER = 0x256aa32B5d9C709E1588D21Ff80a31b0f6446672;
    bytes32 public constant ROUTER_RUNTIME_HASH = 0x03fdafa385dbfe67235011d471822273e3a2c84fac5ab305058959db602df5a2;
    bytes32 public constant VAULT_RUNTIME_HASH = 0xff6b4155860a506a2188d2bf92c001ab7362e8303cb304ed65243d64e5adc658;
    bytes32 public constant BUILD_ID = keccak256("HOODSET_BASKET_ORDERS_V1");
    uint256 public constant PACKAGE_HSET = 300000 ether;
    uint256 public constant PACKAGE_CREDITS = 100;
    address public serviceExecutor;
    address public serviceRecipient;
    uint256 public nextId = 1;
    uint256 public totalEscrow;

    struct Order {
        address owner;
        address vault;
        uint256 budget;
        uint256 maxPrice; // USDG per full share, 18 decimals; not a USD oracle mark
        uint256 minimumShares;
        uint64 expiresAt;
        bool active;
        bool automatic;
        uint256 revision;
    }
    mapping(uint256 => Order) public orders;
    struct Fill { uint256 spent; uint256 shares; uint64 blockNumber; }
    mapping(uint256 => Fill) public fills;
    mapping(address => uint256[]) private _owned;
    mapping(address => uint256[3]) private _slots;
    mapping(address => uint256) public executionCredits;
    mapping(address => uint256) public executionsUsed;

    error Invalid(); error NotOwner(); error Inactive(); error Changed();
    error Limit(); error TransferError(); error NoCredits(); error AutomaticLimit();
    event CreditsPurchased(address indexed account, address indexed recipient, uint256 hset, uint256 credits);
    event ExecutionCharged(address indexed account, uint256 indexed id, uint256 credits);
    event Opened(uint256 indexed id, address indexed owner, address indexed vault, uint256 budget, uint256 maxPrice, uint256 minimumShares, uint64 expiresAt, bool automatic);
    event Filled(uint256 indexed id, address indexed owner, address indexed vault, uint256 spent, uint256 shares, uint256 unspent, uint256[] componentRefunds);
    event Cancelled(uint256 indexed id, address indexed owner, uint256 returnedUSDG);

    constructor(address executor, address recipient) {
        if (block.chainid != 4663 || executor == address(0) || recipient == address(0) || executor == recipient ||
            ROUTER.codehash != ROUTER_RUNTIME_HASH || address(HSET).code.length == 0 || address(USDG).code.length == 0) revert Invalid();
        serviceExecutor = executor;
        serviceRecipient = recipient;
    }
    function buyCredits(uint16 packages) external nonReentrant {
        if (packages == 0 || packages > 100 || msg.sender == serviceRecipient) revert Invalid();
        uint256 amount = PACKAGE_HSET * packages;
        uint256 beforeRecipient = HSET.balanceOf(serviceRecipient);
        uint256 beforeOwner = HSET.balanceOf(msg.sender);
        HSET.safeTransferFrom(msg.sender, serviceRecipient, amount);
        if (HSET.balanceOf(serviceRecipient) != beforeRecipient + amount || HSET.balanceOf(msg.sender) != beforeOwner - amount) revert TransferError();
        executionCredits[msg.sender] += PACKAGE_CREDITS * packages;
        emit CreditsPurchased(msg.sender, serviceRecipient, amount, PACKAGE_CREDITS * packages);
    }
    function ownedCount(address owner) external view returns (uint256) { return _owned[owner].length; }
    function ownedId(address owner, uint256 index) external view returns (uint256) { return _owned[owner][index]; }
    function automaticCount(address owner) external view returns (uint256 count) {
        for (uint256 i; i < 3; i++) {
            Order storage o = orders[_slots[owner][i]];
            if (o.active && block.timestamp < o.expiresAt) count++;
        }
    }
    function _reserveSlot(address owner, uint256 id) private {
        if (executionCredits[owner] == 0) revert NoCredits();
        for (uint256 i; i < 3; i++) {
            Order storage previous = orders[_slots[owner][i]];
            if (!previous.active || block.timestamp >= previous.expiresAt) { _slots[owner][i] = id; return; }
        }
        revert AutomaticLimit();
    }
    function minimumFor(uint256 budget, uint256 maxPrice) public pure returns (uint256) {
        if (budget < 1e6 || budget > 1e12 || maxPrice == 0 || maxPrice > 1e30) revert Invalid();
        return Math.mulDiv(budget, 1e30, maxPrice, Math.Rounding.Ceil);
    }
    function open(address vaultAddress, uint256 budget, uint256 maxPrice, uint64 expiresAt, bool automatic) external nonReentrant returns (uint256 id) {
        IExistingVault v = _vault(vaultAddress);
        uint256 minimum = minimumFor(budget, maxPrice);
        if (expiresAt <= block.timestamp || expiresAt > block.timestamp + 90 days || minimum > v.maxSupply() - v.totalSupply()) revert Invalid();
        id = nextId++;
        if (automatic) _reserveSlot(msg.sender, id);
        uint256 beforeBalance = USDG.balanceOf(address(this));
        USDG.safeTransferFrom(msg.sender, address(this), budget);
        if (USDG.balanceOf(address(this)) != beforeBalance + budget) revert TransferError();
        totalEscrow += budget;
        orders[id] = Order(msg.sender, vaultAddress, budget, maxPrice, minimum, expiresAt, true, automatic, 0);
        _owned[msg.sender].push(id);
        emit Opened(id, msg.sender, vaultAddress, budget, maxPrice, minimum, expiresAt, automatic);
    }
    function cancel(uint256 id) external nonReentrant {
        Order storage o = orders[id];
        if (o.owner != msg.sender) revert NotOwner();
        if (!o.active) revert Inactive();
        o.active = false;
        o.revision++;
        totalEscrow -= o.budget;
        _send(USDG, o.owner, o.budget);
        emit Cancelled(id, o.owner, o.budget);
    }
    function execute(uint256 id, uint256 revision, uint256 minimumShares, HoodsetBasketRouter.Route[] calldata routes, uint256 deadline) external nonReentrant {
        Order storage o = orders[id];
        if (!o.active || block.timestamp >= o.expiresAt || block.timestamp > deadline || deadline > block.timestamp + 120) revert Inactive();
        if (o.revision != revision) revert Changed();
        if (minimumShares < o.minimumShares) revert Limit();
        if (msg.sender == serviceExecutor && (!o.automatic || executionCredits[o.owner] == 0)) revert NoCredits();
        IExistingVault v = _vault(o.vault);
        address[] memory assets = v.assets();
        uint256[] memory baseline = new uint256[](assets.length);
        for (uint256 i; i < assets.length; i++) baseline[i] = IERC20(assets[i]).balanceOf(address(this));
        uint256 beforeUSDG = USDG.balanceOf(address(this));
        uint256 beforeShares = v.balanceOf(address(this));
        o.active = false;
        o.revision++;
        USDG.forceApprove(ROUTER, o.budget);
        HoodsetBasketRouter(ROUTER).buy(o.vault, o.budget, minimumShares, deadline, new uint256[](assets.length), routes);
        USDG.forceApprove(ROUTER, 0);
        uint256 afterUSDG = USDG.balanceOf(address(this));
        if (afterUSDG > beforeUSDG || beforeUSDG - afterUSDG > o.budget) revert TransferError();
        uint256 spent = beforeUSDG - afterUSDG;
        uint256 shares = v.balanceOf(address(this)) - beforeShares;
        if (spent == 0 || shares < minimumShares || Math.mulDiv(spent, 1e30, shares, Math.Rounding.Ceil) > o.maxPrice) revert Limit();
        totalEscrow -= o.budget;
        if (msg.sender == serviceExecutor) {
            executionCredits[o.owner]--;
            executionsUsed[o.owner]++;
            emit ExecutionCharged(o.owner, id, 1);
        }
        _send(v, o.owner, shares);
        uint256[] memory refunds = new uint256[](assets.length);
        for (uint256 i; i < assets.length; i++) {
            uint256 afterBalance = IERC20(assets[i]).balanceOf(address(this));
            if (afterBalance < baseline[i]) revert TransferError();
            refunds[i] = afterBalance - baseline[i];
            if (refunds[i] > 0) _send(IERC20(assets[i]), o.owner, refunds[i]);
        }
        uint256 unspent = o.budget - spent;
        if (unspent > 0) _send(USDG, o.owner, unspent);
        if (USDG.balanceOf(address(this)) < totalEscrow) revert TransferError();
        fills[id] = Fill(spent, shares, uint64(block.number));
        emit Filled(id, o.owner, o.vault, spent, shares, unspent, refunds);
    }
    function _vault(address a) private view returns (IExistingVault v) {
        if (a.codehash != VAULT_RUNTIME_HASH || ROUTER.codehash != ROUTER_RUNTIME_HASH) revert Invalid();
        v = IExistingVault(a);
        address[] memory assets = v.assets();
        if (assets.length < 2 || assets.length > 12) revert Invalid();
        for (uint256 i; i < assets.length; i++) {
            if (!CanonicalAssets.allowed(assets[i]) || IBasketOrderStock(assets[i]).oraclePaused()) revert Invalid();
        }
    }
    function _send(IERC20 token, address receiver, uint256 amount) private {
        uint256 beforeSender = token.balanceOf(address(this));
        uint256 beforeReceiver = token.balanceOf(receiver);
        token.safeTransfer(receiver, amount);
        if (token.balanceOf(address(this)) != beforeSender - amount || token.balanceOf(receiver) != beforeReceiver + amount) revert TransferError();
    }
}
