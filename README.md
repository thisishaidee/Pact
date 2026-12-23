# Pact

Stake behind your word.

Pact is an on chain commitment app on Monad testnet. Stake testnet MON behind a personal goal, name an arbiter you trust, and share the public pact page. If the arbiter verifies success, you withdraw your stake. If the arbiter rejects, or the deadline plus a three day grace window passes with no verification, anyone can burn the stake to the dead address.

Live app: https://pact-haidee.vercel.app
Mirror: https://pact-haidee.pages.dev

Contract on Monad testnet, chain 10143: `0x34981ee548CbD442029BF1e3AA4474Aa85b87931`

Genesis pact transaction: `0x47c916728015a92c274c5a83bf8cba24bcfea2780fce85ccc16caaf2ecca4a67`

## Testnet warning

This is a testnet MVP. Test MON has no value. Stake is capped at 1 MON in the contract. Do not deploy this to mainnet or stake real funds without an independent review and a capped public test period. The burn mechanic means a bug can destroy funds permanently.

## How it works

1. Owner calls `createPact(goalHash, deadline, arbiter)` with native MON. Goal text stays in the share link, only its hash is stored on chain.
2. Arbiter calls `verify(id)` or `reject(id)`. Arbiter can never receive funds.
3. Owner calls `withdraw(id)` only after verification.
4. Anyone calls `burn(id)` after rejection, or after deadline plus three days with no verification. Funds go to `0x000000000000000000000000000000000000dEaD`.

States: Active, Verified, Rejected, Withdrawn, Burned.

## Threat model

- Arbiter stealing: impossible by construction. No function pays the arbiter.
- Owner early exit: withdraw reverts unless state is Verified.
- Admin drain: there is no admin, owner key, pause, or upgrade proxy.
- Reentrancy: withdraw and burn use checks effects interactions plus a reentrancy guard. Tested with a reentrant owner contract.
- Double spend: state moves before payout and stake is zeroed. Double withdraw and double burn revert.
- Arbiter disappears: expiry plus grace lets anyone burn, funds never lock forever.
- Arbiter collusion: social trust by design. Choose an arbiter whose word means something. The contract cannot judge real world truth.
- Deadline games: verify is blocked after deadline plus grace. Burn is blocked before it.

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

Static page in `web/index.html`. Wallet connect adds Monad testnet, creates pacts, and shared links look like `?id=1&goal=Ship%20it`. The shared page reads state from chain, shows a countdown, and exposes arbiter verify and reject, owner withdraw, and burn.

## Licence

MIT
