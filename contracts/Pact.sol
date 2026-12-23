// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/// @title Pact v2
/// @notice Testnet commitment escrow with arbiter trust fixes: a backup
///         arbiter, owner evidence the verdict must reference, and partial
///         refunds. Stake behind a goal, earn back a share, the rest burns.
/// @dev No admin, no proxy, no drain path. Arbiters can never receive funds.
///
/// Timeline design:
/// - Owner submits evidence (hash plus link) before the deadline. No
///   evidence, no verdict: the pact can only expire and burn.
/// - Primary arbiter decides a refund percent 0 to 100, referencing the
///   exact evidence hash, any time up to deadline plus GRACE_PERIOD.
/// - Owner may dispute a primary decision within DISPUTE_WINDOW. The
///   backup arbiter then gives the final decision.
/// - If the primary is silent, the backup may decide directly once the
///   deadline passes, up to deadline plus GRACE_PERIOD plus BACKUP_WINDOW.
///   A backup decision is final, no dispute.
/// - Settlement pays floor(stake * refundPercent / 100) to the owner and
///   burns the remainder, dust included, in one transaction. Settlement
///   opens when a decision is final, or the dispute window passes with no
///   dispute, or a disputed pact waits BACKUP_WINDOW with no backup ruling
///   (the primary decision then stands).
/// - With no decision at all by deadline plus GRACE_PERIOD plus
///   BACKUP_WINDOW, anyone can burn the full stake. Funds never lock.
contract Pact {
    enum State { None, Active, Decided, Disputed, Settled, Burned }

    struct Commitment {
        address owner;
        address arbiter;
        address backupArbiter;
        bytes32 goalHash;
        bytes32 evidenceHash;
        string evidenceUri;
        uint256 stake;
        uint64 deadline;
        uint64 decidedAt;
        uint64 disputedAt;
        uint8 refundPercent;
        bool finalDecision;
        State state;
    }

    address public constant BURN_ADDRESS = 0x000000000000000000000000000000000000dEaD;
    uint256 public constant MAX_STAKE = 1 ether;
    uint64 public constant GRACE_PERIOD = 3 days;
    uint64 public constant DISPUTE_WINDOW = 2 days;
    uint64 public constant BACKUP_WINDOW = 2 days;
    uint64 public constant MIN_DURATION = 1 hours;
    uint64 public constant MAX_DURATION = 365 days;
    uint256 public constant MAX_EVIDENCE_URI = 256;

    uint256 public nextId = 1;
    mapping(uint256 => Commitment) public pacts;
    uint256 private _lock = 1;

    event PactCreated(uint256 indexed id, address indexed owner, address indexed arbiter, address backupArbiter, bytes32 goalHash, uint256 stake, uint64 deadline);
    event EvidenceSubmitted(uint256 indexed id, bytes32 evidenceHash, string evidenceUri);
    event PactDecided(uint256 indexed id, address indexed arbiter, uint8 refundPercent, bytes32 evidenceHash, bool finalDecision);
    event PactDisputed(uint256 indexed id, address indexed owner);
    event PactSettled(uint256 indexed id, address indexed owner, uint256 refund, uint256 burned);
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
    error NoEvidence();
    error EvidenceMismatch();
    error BadPercent();
    error BadEvidence();
    error TransferFailed();
    error Reentrant();

    modifier nonReentrant() {
        if (_lock != 1) revert Reentrant();
        _lock = 2;
        _;
        _lock = 1;
    }

    function createPact(bytes32 goalHash, uint64 deadline, address arbiter, address backupArbiter)
        external payable returns (uint256 id)
    {
        if (msg.value == 0) revert ZeroStake();
        if (msg.value > MAX_STAKE) revert StakeTooLarge();
        if (arbiter == address(0) || backupArbiter == address(0) ||
            arbiter == msg.sender || backupArbiter == msg.sender ||
            arbiter == backupArbiter) revert BadArbiter();
        if (deadline < block.timestamp + MIN_DURATION || deadline > block.timestamp + MAX_DURATION) revert BadDeadline();
        id = nextId++;
        Commitment storage p = pacts[id];
        p.owner = msg.sender;
        p.arbiter = arbiter;
        p.backupArbiter = backupArbiter;
        p.goalHash = goalHash;
        p.stake = msg.value;
        p.deadline = deadline;
        p.state = State.Active;
        emit PactCreated(id, msg.sender, arbiter, backupArbiter, goalHash, msg.value, deadline);
    }

    function submitEvidence(uint256 id, bytes32 evidenceHash, string calldata evidenceUri) external {
        Commitment storage p = _get(id);
        if (msg.sender != p.owner) revert NotOwner();
        if (p.state != State.Active) revert WrongState();
        if (block.timestamp > p.deadline) revert TooLate();
        if (evidenceHash == bytes32(0) || bytes(evidenceUri).length == 0 ||
            bytes(evidenceUri).length > MAX_EVIDENCE_URI) revert BadEvidence();
        p.evidenceHash = evidenceHash;
        p.evidenceUri = evidenceUri;
        emit EvidenceSubmitted(id, evidenceHash, evidenceUri);
    }

    function decide(uint256 id, uint8 refundPercent, bytes32 evidenceHash) external {
        Commitment storage p = _get(id);
        if (msg.sender != p.arbiter) revert NotArbiter();
        if (p.state != State.Active) revert WrongState();
        if (block.timestamp > uint256(p.deadline) + GRACE_PERIOD) revert TooLate();
        _checkVerdict(p, refundPercent, evidenceHash);
        _applyDecision(p, refundPercent, false);
        emit PactDecided(id, msg.sender, refundPercent, evidenceHash, false);
    }

    function dispute(uint256 id) external {
        Commitment storage p = _get(id);
        if (msg.sender != p.owner) revert NotOwner();
        if (p.state != State.Decided || p.finalDecision) revert WrongState();
        if (block.timestamp > uint256(p.decidedAt) + DISPUTE_WINDOW) revert TooLate();
        p.state = State.Disputed;
        p.disputedAt = uint64(block.timestamp);
        emit PactDisputed(id, msg.sender);
    }

    function backupDecide(uint256 id, uint8 refundPercent, bytes32 evidenceHash) external {
        Commitment storage p = _get(id);
        if (msg.sender != p.backupArbiter) revert NotArbiter();
        if (p.state == State.Active) {
            if (block.timestamp <= p.deadline) revert TooEarly();
            if (block.timestamp > uint256(p.deadline) + GRACE_PERIOD + BACKUP_WINDOW) revert TooLate();
        } else if (p.state == State.Disputed) {
            if (block.timestamp > uint256(p.disputedAt) + BACKUP_WINDOW) revert TooLate();
        } else {
            revert WrongState();
        }
        _checkVerdict(p, refundPercent, evidenceHash);
        _applyDecision(p, refundPercent, true);
        emit PactDecided(id, msg.sender, refundPercent, evidenceHash, true);
    }

    function withdraw(uint256 id) external nonReentrant {
        Commitment storage p = _get(id);
        if (!_settleable(p)) {
            if (p.state == State.Decided || p.state == State.Disputed) revert TooEarly();
            revert WrongState();
        }
        uint256 stake = p.stake;
        uint256 refund = (stake * p.refundPercent) / 100;
        uint256 burned = stake - refund;
        address owner = p.owner;
        p.state = State.Settled;
        p.stake = 0;
        emit PactSettled(id, owner, refund, burned);
        if (burned > 0) {
            (bool okBurn, ) = BURN_ADDRESS.call{value: burned}("");
            if (!okBurn) revert TransferFailed();
        }
        if (refund > 0) {
            (bool okRefund, ) = owner.call{value: refund}("");
            if (!okRefund) revert TransferFailed();
        }
    }

    function burn(uint256 id) external nonReentrant {
        Commitment storage p = _get(id);
        if (p.state != State.Active) revert WrongState();
        if (block.timestamp <= uint256(p.deadline) + GRACE_PERIOD + BACKUP_WINDOW) revert TooEarly();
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

    function _settleable(Commitment storage p) internal view returns (bool) {
        if (p.state == State.Decided) {
            return p.finalDecision || block.timestamp > uint256(p.decidedAt) + DISPUTE_WINDOW;
        }
        if (p.state == State.Disputed) {
            return block.timestamp > uint256(p.disputedAt) + BACKUP_WINDOW;
        }
        return false;
    }

    function _checkVerdict(Commitment storage p, uint8 refundPercent, bytes32 evidenceHash) internal view {
        if (refundPercent > 100) revert BadPercent();
        if (p.evidenceHash == bytes32(0)) revert NoEvidence();
        if (evidenceHash != p.evidenceHash) revert EvidenceMismatch();
    }

    function _applyDecision(Commitment storage p, uint8 refundPercent, bool isFinal) internal {
        p.refundPercent = refundPercent;
        p.decidedAt = uint64(block.timestamp);
        p.finalDecision = isFinal;
        p.state = State.Decided;
    }

    function _get(uint256 id) internal view returns (Commitment storage p) {
        p = pacts[id];
        if (p.state == State.None) revert NotFound();
    }
}
