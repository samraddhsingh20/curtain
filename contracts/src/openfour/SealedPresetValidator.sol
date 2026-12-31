// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import {IOpenFourPresetValidator} from "src/openfour/vendor/IOpenFourPresetValidator.sol";
import {OpenFourTypes} from "src/openfour/vendor/OpenFourTypes.sol";

/// @title SealedPresetValidator
/// @notice Accepts only tokens that can be sold by a sealed auction: half for the winners, half for the pool, and all
///         modules bound to the one portal that settles auctions.
contract SealedPresetValidator is IOpenFourPresetValidator {
    uint256 public constant MAX_SUPPLY = 1_000_000_000 ether;
    uint256 public constant SALE_AMOUNT = 500_000_000 ether;
    address public immutable portal;

    error InvalidParam(string field);

    constructor(address portal_) {
        portal = portal_;
    }

    function validate(uint256, OpenFourTypes.TokenInitParams calldata p) external view override {
        if (p.maxSupply != MAX_SUPPLY) revert InvalidParam("maxSupply");
        if (p.saleAmount != SALE_AMOUNT) revert InvalidParam("saleAmount");
        if (p.quoteAsset == address(0)) revert InvalidParam("quoteAsset");
        bytes32 expected = keccak256(abi.encode(portal));
        if (keccak256(p.curveParams) != expected) revert InvalidParam("curveParams");
        if (keccak256(p.tradeParams) != expected) revert InvalidParam("tradeParams");
        if (keccak256(p.migrateParams) != expected) revert InvalidParam("migrateParams");
        if (p.tokenParams.length + p.vaultParams.length + p.customDataParams.length != 0) {
            revert InvalidParam("unused");
        }
    }
}
