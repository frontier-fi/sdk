// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

interface IERC20 {
    function balanceOf(address) external view returns (uint256);
    function transfer(address, uint256) external returns (bool);
    function transferFrom(address, address, uint256) external returns (bool);
}

/// Minimal ERC4626 vault for fork tests. Yield is simulated by donating `asset` to this contract.
contract MockERC4626 {
    string public constant name = "Mock ERC4626";
    string public constant symbol = "mERC4626";
    uint8 public constant decimals = 18;
    address public immutable asset;
    uint256 public totalSupply;
    mapping(address => uint256) public balanceOf;
    mapping(address => mapping(address => uint256)) public allowance;

    event Transfer(address indexed from, address indexed to, uint256 value);
    event Approval(address indexed owner, address indexed spender, uint256 value);

    constructor(address asset_) { asset = asset_; }

    function approve(address s, uint256 a) external returns (bool) { allowance[msg.sender][s] = a; emit Approval(msg.sender, s, a); return true; }
    function transfer(address to, uint256 a) external returns (bool) { _move(msg.sender, to, a); return true; }
    function transferFrom(address f, address to, uint256 a) external returns (bool) {
        uint256 al = allowance[f][msg.sender];
        if (al != type(uint256).max) allowance[f][msg.sender] = al - a;
        _move(f, to, a); return true;
    }
    function _move(address f, address t, uint256 a) internal { balanceOf[f] -= a; balanceOf[t] += a; emit Transfer(f, t, a); }
    function _mint(address t, uint256 a) internal { totalSupply += a; balanceOf[t] += a; emit Transfer(address(0), t, a); }
    function _burn(address f, uint256 a) internal { balanceOf[f] -= a; totalSupply -= a; emit Transfer(f, address(0), a); }

    function totalAssets() public view returns (uint256) { return IERC20(asset).balanceOf(address(this)); }
    function _toShares(uint256 a, bool up) internal view returns (uint256) {
        uint256 s = totalSupply; uint256 t = totalAssets();
        if (s == 0 || t == 0) return a;
        return up ? (a * s + t - 1) / t : a * s / t;
    }
    function _toAssets(uint256 sh, bool up) internal view returns (uint256) {
        uint256 s = totalSupply; uint256 t = totalAssets();
        if (s == 0) return sh;
        return up ? (sh * t + s - 1) / s : sh * t / s;
    }
    function convertToShares(uint256 a) external view returns (uint256) { return _toShares(a, false); }
    function convertToAssets(uint256 s) external view returns (uint256) { return _toAssets(s, false); }
    function getRate() external view returns (uint256) { return _toAssets(1e18, false); }
    function previewDeposit(uint256 a) public view returns (uint256) { return _toShares(a, false); }
    function previewMint(uint256 s) public view returns (uint256) { return _toAssets(s, true); }
    function previewWithdraw(uint256 a) public view returns (uint256) { return _toShares(a, true); }
    function previewRedeem(uint256 s) public view returns (uint256) { return _toAssets(s, false); }
    function maxDeposit(address) external pure returns (uint256) { return type(uint256).max; }
    function maxMint(address) external pure returns (uint256) { return type(uint256).max; }
    function maxWithdraw(address o) external view returns (uint256) { return _toAssets(balanceOf[o], false); }
    function maxRedeem(address o) external view returns (uint256) { return balanceOf[o]; }

    function deposit(uint256 a, address r) external returns (uint256 s) {
        s = previewDeposit(a); IERC20(asset).transferFrom(msg.sender, address(this), a); _mint(r, s);
    }
    function mint(uint256 s, address r) external returns (uint256 a) {
        a = previewMint(s); IERC20(asset).transferFrom(msg.sender, address(this), a); _mint(r, s);
    }
    function withdraw(uint256 a, address r, address o) external returns (uint256 s) {
        s = previewWithdraw(a);
        if (msg.sender != o) { uint256 al = allowance[o][msg.sender]; if (al != type(uint256).max) allowance[o][msg.sender] = al - s; }
        _burn(o, s); IERC20(asset).transfer(r, a);
    }
    function redeem(uint256 s, address r, address o) external returns (uint256 a) {
        a = previewRedeem(s);
        if (msg.sender != o) { uint256 al = allowance[o][msg.sender]; if (al != type(uint256).max) allowance[o][msg.sender] = al - s; }
        _burn(o, s); IERC20(asset).transfer(r, a);
    }
}
