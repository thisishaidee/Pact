// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;
import "./Pact.sol";

/// @notice Test helper: tries to reenter withdraw during payout.
contract ReentrantOwner {
    Pact public pact;
    uint256 public id;
    bool public attacked;

    constructor(Pact _pact) { pact = _pact; }

    function create(bytes32 goalHash, uint64 deadline, address arbiter) external payable {
        id = pact.createPact{value: msg.value}(goalHash, deadline, arbiter);
    }

    function withdraw() external { pact.withdraw(id); }

    receive() external payable {
        if (!attacked) {
            attacked = true;
            try pact.withdraw(id) {} catch {}
        }
    }
}
