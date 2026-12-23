// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/// @title Pact
/// @notice Testnet commitment escrow. Stake behind a goal. Arbiter verifies
///         or rejects. Owner withdraws only after verification. Rejected or
///         expired stakes burn to a fixed dead address.
/// @dev No admin, no proxy, no drain path. Arbiter can never receive funds.
contract Pact {
    enum State { None, Active, Verified, Rejected, Withdrawn, Burned }

    struct Commitment {
        address owner;
        address arbiter;
        bytes32 goalHash;
        uint256 stake;
        uint64 deadline;
        State state;
    }

    address public constant BURN_ADDRESS = 0x000000000000000000000000000000000000dEaD;
    uint256 public constant MAX_STAKE = 1 ether; // testnet cap: 1 MON
    uint64 public constant GRACE_PERIOD = 3 days;
    uint64 public constant MIN_DURATION = 1 hours;
    uint64 public constant MAX_DURATION = 365 days;

    uint256 public nextId = 1;
    mapping(uint256 => Commitment) public pacts;
    uint256 private _lock = 1;

    event PactCreated(uint256 indexed id, address indexed owner, address indexed arbiter, bytes32 goalHash, uint256 stake, uint64 deadline);
    event PactVerified(uint256 indexed id, address indexed arbiter);
    event PactRejected(uint256 indexed id, address indexed arbiter);
    event PactWithdrawn(uint256 indexed id, address indexed owner, uint256 stake);
    event PactBurned(uint256 indexed id, address indexed caller, uint256 stake);

    error ZeroStake();
    error StakeTooLarge();
    error BadArbiter();
    error BadDeadline();
    error NotFound();
    error NotArbiter();
    error NotOwner();
    error WrongState();
    error TooLate();
    error TooEarly();
    error TransferFailed();
    error Reentrant();

    modifier nonReentrant() {
        if (_lock != 1) revert Reentrant();
        _lock = 2;
        _;
        _lock = 1;
    }

    function createPact(bytes32 goalHash, uint64 deadline, address arbiter)
        external
        payable
        returns (uint256 id)
    {
        if (msg.value == 0) revert ZeroStake();
        if (msg.value > MAX_STAKE) revert StakeTooLarge();
        if (arbiter == address(0) || arbiter == msg.sender) revert BadArbiter();
        if (deadline < block.timestamp + MIN_DURATION || deadline > block.timestamp + MAX_DURATION) {
            revert BadDeadline();
        }
        id = nextId++;
        pacts[id] = Commitment({
            owner: msg.sender,
            arbiter: arbiter,
            goalHash: goalHash,
            stake: msg.value,
            deadline: deadline,
            state: State.Active
        });
        emit PactCreated(id, msg.sender, arbiter, goalHash, msg.value, deadline);
    }

    function verify(uint256 id) external {
        Commitment storage p = _get(id);
        if (msg.sender != p.arbiter) revert NotArbiter();
        if (p.state != State.Active) revert WrongState();
        if (block.timestamp > uint256(p.deadline) + GRACE_PERIOD) revert TooLate();
        p.state = State.Verified;
        emit PactVerified(id, msg.sender);
    }

    function reject(uint256 id) external {
        Commitment storage p = _get(id);
        if (msg.sender != p.arbiter) revert NotArbiter();
        if (p.state != State.Active) revert WrongState();
        p.state = State.Rejected;
        emit PactRejected(id, msg.sender);
    }

    function withdraw(uint256 id) external nonReentrant {
        Commitment storage p = _get(id);
        if (msg.sender != p.owner) revert NotOwner();
        if (p.state != State.Verified) revert WrongState();
        uint256 amount = p.stake;
        p.state = State.Withdrawn;
        p.stake = 0;
        emit PactWithdrawn(id, msg.sender, amount);
        (bool ok, ) = msg.sender.call{value: amount}("");
        if (!ok) revert TransferFailed();
    }

    /// @notice Anyone can burn a rejected pact, or an active pact past
    ///         deadline plus grace with no verification.
    function burn(uint256 id) external nonReentrant {
        Commitment storage p = _get(id);
        bool rejected = p.state == State.Rejected;
        bool expired = p.state == State.Active &&
            block.timestamp > uint256(p.deadline) + GRACE_PERIOD;
        if (!rejected && !expired) {
            if (p.state == State.Active) revert TooEarly();
            revert WrongState();
        }
        uint256 amount = p.stake;
        p.state = State.Burned;
        p.stake = 0;
        emit PactBurned(id, msg.sender, amount);
        (bool ok, ) = BURN_ADDRESS.call{value: amount}("");
        if (!ok) revert TransferFailed();
    }

    function getPact(uint256 id) external view returns (Commitment memory) {
        return _get(id);
    }

    function _get(uint256 id) internal view returns (Commitment storage p) {
        p = pacts[id];
        if (p.state == State.None) revert NotFound();
    }
}
