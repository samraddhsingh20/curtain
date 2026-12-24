// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import {FHE, euint64} from "@fhevm/solidity/lib/FHE.sol";
import {ZamaMultiChainConfig} from "@fhevm/solidity/config/ZamaConfig.sol";
import {ERC7984} from "@openzeppelin/confidential-contracts/token/ERC7984/ERC7984.sol";
import {
    ERC7984ERC20Wrapper
} from "@openzeppelin/confidential-contracts/token/ERC7984/extensions/ERC7984ERC20Wrapper.sol";
import {IERC20} from "@openzeppelin/contracts/interfaces/IERC20.sol";

interface IWBNB {
    function deposit() external payable;
    function withdraw(uint256 amount) external;
}

/// @title ConfidentialBNB
/// @notice WBNB with encrypted balances (ERC-7984). One unit is one gwei of BNB (9 decimals).
contract ConfidentialBNB is ZamaMultiChainConfig, ERC7984ERC20Wrapper {
    error DustAmount();

    constructor(IERC20 wbnb) ERC7984("Confidential BNB", "cBNB", "") ERC7984ERC20Wrapper(wbnb) {}

    /// @notice Turn BNB into confidential BNB for `to`. The deposited amount is public.
    /// @return minted The new encrypted amount. The caller may use it in this transaction.
    function deposit(address to) external payable returns (euint64 minted) {
        if (msg.value == 0 || msg.value % rate() != 0) revert DustAmount();
        IWBNB(underlying()).deposit{value: msg.value}();
        // Safe cast: `_checkConfidentialTotalSupply` bounds the whole WBNB balance below 2^52 units.
        minted = _mint(to, FHE.asEuint64(uint64(msg.value / rate())));
        FHE.allowTransient(minted, msg.sender);
    }

    /// @notice 2^52 units, 4.5 million BNB. Sealed launches multiply amounts by 2^12 and rely on this bound to
    ///         stay inside 64 bits, where an overflow would be silent.
    function maxTotalSupply() public pure override returns (uint256) {
        return 1 << 52;
    }

    function _maxDecimals() internal pure override returns (uint8) {
        return 9;
    }
}
