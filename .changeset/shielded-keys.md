---
'@solana/wallet-adapter-base': minor
'@solana/wallet-adapter-react': minor
'@solana/wallet-adapter-ledger': minor
---

Add `useWallet().shielded` (`getPublicKeys`, `decrypt`, `grantView`), `ShieldedViewGrantStore`, optional off-chain
`derivationVersion` (`'v0' | 'v1'`), and opt-in TSPP shielded keys support on `LedgerWalletAdapter`.
