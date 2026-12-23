const { expect } = require("chai");
const { ethers } = require("hardhat");
const { time } = require("@nomicfoundation/hardhat-network-helpers");

const DEAD = "0x000000000000000000000000000000000000dEaD";
const GOAL = ethers.keccak256(ethers.toUtf8Bytes("ship the thing"));
const EV = ethers.keccak256(ethers.toUtf8Bytes("evidence-v1"));
const EV2 = ethers.keccak256(ethers.toUtf8Bytes("evidence-v2"));
const URI = "https://example.com/proof";
const STAKE = ethers.parseEther("0.1");
const DAY = 86400;

async function deploy() {
  const [owner, arbiter, backup, stranger] = await ethers.getSigners();
  const pact = await (await ethers.getContractFactory("Pact")).deploy();
  const deadline = (await time.latest()) + 7 * DAY;
  return { pact, owner, arbiter, backup, stranger, deadline };
}
async function create(pact, owner, arbiter, backup, deadline, stake = STAKE) {
  await pact.connect(owner).createPact(GOAL, deadline, arbiter.address, backup.address, { value: stake });
  return 1n;
}
async function withEvidence(ctx, stake) {
  const id = await create(ctx.pact, ctx.owner, ctx.arbiter, ctx.backup, ctx.deadline, stake);
  await ctx.pact.connect(ctx.owner).submitEvidence(id, EV, URI);
  return id;
}

describe("Pact v2", function () {
  it("creates with distinct backup arbiter stored", async function () {
    const ctx = await deploy();
    const id = await create(ctx.pact, ctx.owner, ctx.arbiter, ctx.backup, ctx.deadline);
    const p = await ctx.pact.getPact(id);
    expect(p.backupArbiter).to.equal(ctx.backup.address);
    expect(p.state).to.equal(1n);
  });

  it("rejects bad arbiters: self, same, zero backup", async function () {
    const { pact, owner, arbiter, backup, deadline } = await deploy();
    await expect(pact.connect(owner).createPact(GOAL, deadline, owner.address, backup.address, { value: STAKE })).to.be.revertedWithCustomError(pact, "BadArbiter");
    await expect(pact.connect(owner).createPact(GOAL, deadline, arbiter.address, owner.address, { value: STAKE })).to.be.revertedWithCustomError(pact, "BadArbiter");
    await expect(pact.connect(owner).createPact(GOAL, deadline, arbiter.address, arbiter.address, { value: STAKE })).to.be.revertedWithCustomError(pact, "BadArbiter");
    await expect(pact.connect(owner).createPact(GOAL, deadline, arbiter.address, ethers.ZeroAddress, { value: STAKE })).to.be.revertedWithCustomError(pact, "BadArbiter");
  });

  it("rejects zero stake, oversize, bad deadline", async function () {
    const { pact, arbiter, backup, deadline } = await deploy();
    await expect(pact.createPact(GOAL, deadline, arbiter.address, backup.address, { value: 0 })).to.be.revertedWithCustomError(pact, "ZeroStake");
    await expect(pact.createPact(GOAL, deadline, arbiter.address, backup.address, { value: ethers.parseEther("1.1") })).to.be.revertedWithCustomError(pact, "StakeTooLarge");
    await expect(pact.createPact(GOAL, (await time.latest()) + 60, arbiter.address, backup.address, { value: STAKE })).to.be.revertedWithCustomError(pact, "BadDeadline");
  });

  it("evidence: owner only, before deadline, replaceable, verdict must match", async function () {
    const ctx = await deploy();
    const id = await create(ctx.pact, ctx.owner, ctx.arbiter, ctx.backup, ctx.deadline);
    await expect(ctx.pact.connect(ctx.stranger).submitEvidence(id, EV, URI)).to.be.revertedWithCustomError(ctx.pact, "NotOwner");
    await expect(ctx.pact.connect(ctx.arbiter).decide(id, 100, EV)).to.be.revertedWithCustomError(ctx.pact, "NoEvidence");
    await ctx.pact.connect(ctx.owner).submitEvidence(id, EV, URI);
    await ctx.pact.connect(ctx.owner).submitEvidence(id, EV2, URI + "/2");
    await expect(ctx.pact.connect(ctx.arbiter).decide(id, 100, EV)).to.be.revertedWithCustomError(ctx.pact, "EvidenceMismatch");
    await ctx.pact.connect(ctx.arbiter).decide(id, 100, EV2);
    expect((await ctx.pact.getPact(id)).evidenceUri).to.equal(URI + "/2");
  });

  it("evidence after deadline reverts", async function () {
    const ctx = await deploy();
    const id = await create(ctx.pact, ctx.owner, ctx.arbiter, ctx.backup, ctx.deadline);
    await time.increaseTo(ctx.deadline + 1);
    await expect(ctx.pact.connect(ctx.owner).submitEvidence(id, EV, URI)).to.be.revertedWithCustomError(ctx.pact, "TooLate");
  });

  it("full refund settles after dispute window, nothing burns", async function () {
    const ctx = await deploy();
    const id = await withEvidence(ctx);
    await ctx.pact.connect(ctx.arbiter).decide(id, 100, EV);
    await expect(ctx.pact.connect(ctx.owner).withdraw(id)).to.be.revertedWithCustomError(ctx.pact, "TooEarly");
    await time.increase(2 * DAY + 1);
    const deadBefore = await ethers.provider.getBalance(DEAD);
    await expect(ctx.pact.connect(ctx.owner).withdraw(id)).to.changeEtherBalances([ctx.owner, ctx.pact], [STAKE, -STAKE]);
    expect(await ethers.provider.getBalance(DEAD)).to.equal(deadBefore);
    expect((await ctx.pact.getPact(id)).state).to.equal(4n);
  });

  it("partial refund: 40 percent back, 60 burns, rounding dust burns", async function () {
    const ctx = await deploy();
    const odd = 101n; // wei, 40% floors to 40, 61 burns
    const id = await withEvidence(ctx, odd);
    await ctx.pact.connect(ctx.arbiter).decide(id, 40, EV);
    await time.increase(2 * DAY + 1);
    const deadBefore = await ethers.provider.getBalance(DEAD);
    await ctx.pact.connect(ctx.stranger).withdraw(id); // anyone settles, owner paid
    expect(await ethers.provider.getBalance(DEAD)).to.equal(deadBefore + 61n);
    expect(await ethers.provider.getBalance(await ctx.pact.getAddress())).to.equal(0n);
  });

  it("zero percent burns everything at settlement", async function () {
    const ctx = await deploy();
    const id = await withEvidence(ctx);
    await ctx.pact.connect(ctx.arbiter).decide(id, 0, EV);
    await time.increase(2 * DAY + 1);
    const deadBefore = await ethers.provider.getBalance(DEAD);
    await ctx.pact.connect(ctx.owner).withdraw(id);
    expect(await ethers.provider.getBalance(DEAD)).to.equal(deadBefore + STAKE);
  });

  it("percent above 100 reverts", async function () {
    const ctx = await deploy();
    const id = await withEvidence(ctx);
    await expect(ctx.pact.connect(ctx.arbiter).decide(id, 101, EV)).to.be.revertedWithCustomError(ctx.pact, "BadPercent");
  });

  it("dispute: backup overrules primary, final, settles at once", async function () {
    const ctx = await deploy();
    const id = await withEvidence(ctx);
    await ctx.pact.connect(ctx.arbiter).decide(id, 0, EV);
    await ctx.pact.connect(ctx.owner).dispute(id);
    expect((await ctx.pact.getPact(id)).state).to.equal(3n);
    await expect(ctx.pact.connect(ctx.owner).withdraw(id)).to.be.revertedWithCustomError(ctx.pact, "TooEarly");
    await ctx.pact.connect(ctx.backup).backupDecide(id, 80, EV);
    const p = await ctx.pact.getPact(id);
    expect(p.refundPercent).to.equal(80n);
    expect(p.finalDecision).to.equal(true);
    const deadBefore = await ethers.provider.getBalance(DEAD);
    await expect(ctx.pact.connect(ctx.owner).withdraw(id)).to.changeEtherBalances([ctx.owner], [ethers.parseEther("0.08")]);
    expect(await ethers.provider.getBalance(DEAD)).to.equal(deadBefore + ethers.parseEther("0.02"));
  });

  it("dispute after window reverts; stranger cannot dispute", async function () {
    const ctx = await deploy();
    const id = await withEvidence(ctx);
    await ctx.pact.connect(ctx.arbiter).decide(id, 50, EV);
    await expect(ctx.pact.connect(ctx.stranger).dispute(id)).to.be.revertedWithCustomError(ctx.pact, "NotOwner");
    await time.increase(2 * DAY + 1);
    await expect(ctx.pact.connect(ctx.owner).dispute(id)).to.be.revertedWithCustomError(ctx.pact, "TooLate");
  });

  it("backup silent in dispute: primary decision stands after backup window", async function () {
    const ctx = await deploy();
    const id = await withEvidence(ctx);
    await ctx.pact.connect(ctx.arbiter).decide(id, 30, EV);
    await ctx.pact.connect(ctx.owner).dispute(id);
    await time.increase(2 * DAY + 1);
    await expect(ctx.pact.connect(ctx.backup).backupDecide(id, 90, EV)).to.be.revertedWithCustomError(ctx.pact, "TooLate");
    await expect(ctx.pact.connect(ctx.owner).withdraw(id)).to.changeEtherBalances([ctx.owner], [ethers.parseEther("0.03")]);
  });

  it("backup covers primary silence only after deadline", async function () {
    const ctx = await deploy();
    const id = await withEvidence(ctx);
    await expect(ctx.pact.connect(ctx.backup).backupDecide(id, 100, EV)).to.be.revertedWithCustomError(ctx.pact, "TooEarly");
    await time.increaseTo(ctx.deadline + 1);
    await ctx.pact.connect(ctx.backup).backupDecide(id, 100, EV);
    await expect(ctx.pact.connect(ctx.owner).withdraw(id)).to.changeEtherBalances([ctx.owner], [STAKE]);
  });

  it("primary too late after grace; backup still open; then burn window", async function () {
    const ctx = await deploy();
    const id = await withEvidence(ctx);
    await time.increaseTo(ctx.deadline + 3 * DAY + 1);
    await expect(ctx.pact.connect(ctx.arbiter).decide(id, 100, EV)).to.be.revertedWithCustomError(ctx.pact, "TooLate");
    await ctx.pact.connect(ctx.backup).backupDecide(id, 60, EV);
    expect((await ctx.pact.getPact(id)).refundPercent).to.equal(60n);
  });

  it("no decision by deadline plus grace plus backup: anyone burns all", async function () {
    const ctx = await deploy();
    const id = await withEvidence(ctx);
    await time.increaseTo(ctx.deadline + 5 * DAY - 10);
    await expect(ctx.pact.connect(ctx.stranger).burn(id)).to.be.revertedWithCustomError(ctx.pact, "TooEarly");
    await time.increaseTo(ctx.deadline + 5 * DAY + 1);
    await expect(ctx.pact.connect(ctx.backup).backupDecide(id, 100, EV)).to.be.revertedWithCustomError(ctx.pact, "TooLate");
    const deadBefore = await ethers.provider.getBalance(DEAD);
    await ctx.pact.connect(ctx.stranger).burn(id);
    expect(await ethers.provider.getBalance(DEAD)).to.equal(deadBefore + STAKE);
  });

  it("arbiters and stranger cannot steal or decide out of role", async function () {
    const ctx = await deploy();
    const id = await withEvidence(ctx);
    await expect(ctx.pact.connect(ctx.stranger).decide(id, 100, EV)).to.be.revertedWithCustomError(ctx.pact, "NotArbiter");
    await expect(ctx.pact.connect(ctx.backup).decide(id, 100, EV)).to.be.revertedWithCustomError(ctx.pact, "NotArbiter");
    await expect(ctx.pact.connect(ctx.arbiter).backupDecide(id, 100, EV)).to.be.revertedWithCustomError(ctx.pact, "NotArbiter");
    await expect(ctx.pact.connect(ctx.arbiter).burn(id)).to.be.revertedWithCustomError(ctx.pact, "TooEarly");
    await ctx.pact.connect(ctx.arbiter).decide(id, 100, EV);
    await time.increase(2 * DAY + 1);
    const arbBefore = await ethers.provider.getBalance(ctx.arbiter.address);
    await ctx.pact.connect(ctx.arbiter).withdraw(id); // settles to owner, not caller
    expect(await ethers.provider.getBalance(ctx.arbiter.address)).to.be.lessThan(arbBefore);
  });

  it("double decide, double settle, settle then burn all fail", async function () {
    const ctx = await deploy();
    const id = await withEvidence(ctx);
    await ctx.pact.connect(ctx.arbiter).decide(id, 100, EV);
    await expect(ctx.pact.connect(ctx.arbiter).decide(id, 0, EV)).to.be.revertedWithCustomError(ctx.pact, "WrongState");
    await time.increase(2 * DAY + 1);
    await ctx.pact.connect(ctx.owner).withdraw(id);
    await expect(ctx.pact.connect(ctx.owner).withdraw(id)).to.be.revertedWithCustomError(ctx.pact, "WrongState");
    await expect(ctx.pact.burn(id)).to.be.revertedWithCustomError(ctx.pact, "WrongState");
    await expect(ctx.pact.connect(ctx.owner).dispute(id)).to.be.revertedWithCustomError(ctx.pact, "WrongState");
  });

  it("owner cannot withdraw while active", async function () {
    const ctx = await deploy();
    const id = await withEvidence(ctx);
    await expect(ctx.pact.connect(ctx.owner).withdraw(id)).to.be.revertedWithCustomError(ctx.pact, "WrongState");
  });

  it("reentrant owner paid exactly once on partial settle", async function () {
    const { pact, owner, arbiter, backup, deadline } = await deploy();
    const helper = await (await ethers.getContractFactory("ReentrantOwner")).deploy(await pact.getAddress());
    await helper.connect(owner).create(GOAL, deadline, arbiter.address, backup.address, { value: STAKE });
    await helper.evidence(EV, URI);
    await pact.connect(arbiter).decide(1n, 50, EV);
    await time.increase(2 * DAY + 1);
    await helper.withdraw();
    expect(await helper.attacked()).to.equal(true);
    expect(await ethers.provider.getBalance(await helper.getAddress())).to.equal(ethers.parseEther("0.05"));
    expect(await ethers.provider.getBalance(await pact.getAddress())).to.equal(0n);
  });

  it("unknown id reverts", async function () {
    const { pact } = await deploy();
    await expect(pact.getPact(99n)).to.be.revertedWithCustomError(pact, "NotFound");
  });
});
