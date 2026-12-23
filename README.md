# Pact

<p align="center"><img src="assets/logo.svg" alt="Pact two triangles hourglass logo" width="96"></p>

<p align="center"><strong>PACT.</strong> Two triangles, one hourglass stem: time running, stake at risk.</p>

Stake behind your word.

Pact is an on chain commitment app on Monad testnet. Stake testnet MON behind a personal goal, name an arbiter and a backup arbiter, submit evidence, and share the public pact page. The arbiter sets a refund percent against your evidence. You earn that share back, the rest burns. If the arbiter is silent or unfair, the backup arbiter gives the final word.

Live app: https://pact-haidee.pages.dev

Contract v2 on Monad testnet, chain 10143: `0x2D7501c4C12C95Ac2689173cd8AF1f95299ea1Fe`

Genesis v2 pact transaction: `0xbee4eac154cdd0bbe8b4f522101893c7b44d50abb6c1cd0ae8d8b1135a3ec2bc`
Genesis evidence transaction: `0x036ca08b7c65b0d7b0e6db8f1fc5dfabc614f4b805be03088643849065d70fb2`

The v1 contract `0x34981ee548CbD442029BF1e3AA4474Aa85b87931` stays on chain as history. The live app points at v2.

## Status

Testnet MVP v2, live on Cloudflare Pages at the link above. Cloudflare is the single home for the frontend.

Genesis v2 pact 1 is Active with 0.01 test MON staked, deadline Dec 30, 2026, evidence pinned on chain, read back from chain with a live countdown on the landing page.

Proof so far: 20 of 20 Hardhat money path tests pass, covering distinct backup arbiter, evidence required and late evidence blocked, verdict evidence matching, partial refund math with rounding dust burned, dispute to backup, backup covering primary silence, backup silence in dispute, expiry burn timing, arbiters cannot steal, double actions blocked, and reentrancy paid exactly once. CI runs on GitHub Actions.

Honest limit: no real wallet signature has been tested yet by HAIDEE on his phone. Until that passes, call this a tested contract with a live frontend, not a proven end to end product.

## Screens

Approved full landing: white base, Instrument Serif headline with Inter body, gradient band with phone cropped half and clean floating cards, problem, how it works, live proof, safety bento, FAQ, gradient call to action and a full footer with Product and Resources links. Light and dark theme toggle in the nav, choice saved on the device. Dark theme is deep purple black with white serif, glass cards and a stronger violet band. Exact two triangles logo, colour blend only. No dashes, no numbering on landing.

Four separate app screens by hash route: `#/create` create pact, `#/public` public pact with countdown and evidence submission, `#/arbiter` arbiter and backup verdict plus dispute, `#/result` settlement refund and burn. Share links open the public screen.

## Arbiter trust design

V1 had one weak point: a single arbiter could go silent or judge unfair, and the outcome was binary. V2 fixes that three ways.

1. Backup arbiter: distinct from owner and primary. If the primary is silent past the deadline, the backup can decide directly. If the owner disputes a primary decision within 2 days, the backup gives the final decision.
2. Evidence: the owner pins an evidence hash and link before the deadline. No evidence means no verdict. Every verdict must reference the exact evidence hash, so no one judges unseen proof.
3. Partial outcome: the arbiter sets a refund percent from 0 to 100 instead of all or nothing. Settlement pays that share to the owner and burns the remainder, rounding dust included, in one transaction.

Timeline: primary decides up to deadline plus 3 days grace. Owner disputes within 2 days of a primary decision. Backup decides a dispute within 2 days, or covers primary silence from the deadline until deadline plus 5 days. If the backup also stays silent in a dispute, the primary decision stands. With no decision at all by deadline plus 5 days, anyone burns the full stake. Funds never lock forever.

## Testnet warning

This is a testnet MVP. Test MON has no value. Stake is capped at 1 MON in the contract. Do not deploy this to mainnet or stake real funds without an independent review and a capped public test period. The burn mechanic means a bug can destroy funds permanently.

## How it works

1. Owner calls `createPact(goalHash, deadline, arbiter, backupArbiter)` with native MON. Goal text stays in the share link, only its hash is stored on chain.
2. Owner calls `submitEvidence(id, evidenceHash, evidenceUri)` before the deadline.
3. Arbiter calls `decide(id, refundPercent, evidenceHash)`. Arbiters can never receive funds.
4. Owner may `dispute(id)` within 2 days. Backup calls `backupDecide(id, refundPercent, evidenceHash)` for the final word.
5. Anyone calls `withdraw(id)` once settlement opens. Refund share goes to the owner, remainder burns to `0x000000000000000000000000000000000000dEaD`.
6. Anyone calls `burn(id)` after deadline plus 5 days with no decision.

States: Active, Decided, Disputed, Settled, Burned.

## Threat model

- Arbiter stealing: impossible by construction. No function pays an arbiter.
- Arbiter silence: backup arbiter covers it after the deadline. Both silent means expiry burn, never locked funds.
- Unfair verdict: owner disputes to the backup within 2 days. Partial refunds soften all or nothing calls.
- Verdict without proof: blocked. Evidence must exist and the verdict must match its hash.
- Owner early exit: withdraw reverts until a decision is settleable.
- Admin drain: there is no admin, owner key, pause, or upgrade proxy.
- Reentrancy: withdraw and burn use checks effects interactions plus a reentrancy guard. Tested with a reentrant owner contract on a partial settle.
- Double spend: state moves before payout and stake is zeroed. Double decide, double settle and settle then burn revert.
- Rounding: refund floors, dust burns. The contract never keeps a remainder.
- Collusion: social trust by design. Choose arbiters whose word means something. The contract cannot judge real world truth.

## Run locally

```bash
npm install
npm test
```

Deploy to Monad testnet with a dedicated funded testnet wallet. Never commit a private key.

```bash
DEPLOYER_PRIVATE_KEY=your_testnet_key npm run deploy:testnet
```

Get test MON from https://faucet.monad.xyz

## Frontend

Static page in `web/index.html`. Wallet connect adds Monad testnet, creates pacts with arbiter and backup fields, and shared links look like `?id=1&goal=Ship%20it`. The shared page reads state from chain, shows evidence, refund percent and countdown, and exposes submit evidence, arbiter decide, dispute, backup final decide, settle, and burn.

## Licence

MIT
