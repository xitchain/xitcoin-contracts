// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";

/// @dev Test stand-in exposing the two vault views read by the escrow.
contract MockBootstrapVault {
    IERC20 public immutable asset;
    uint256 public immutable maxLockedAmount;

    constructor(IERC20 vaultAsset, uint256 vaultCap) {
        asset = vaultAsset;
        maxLockedAmount = vaultCap;
    }
}
