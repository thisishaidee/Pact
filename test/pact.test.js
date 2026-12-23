const { expect } = require("chai");
const { ethers } = require("hardhat");
const { time } = require("@nomicfoundation/hardhat-network-helpers");

const DEAD = "0x000000000000000000000000000000000000dEaD";
const GOAL = ethers.keccak256(ethers.toUtf8Bytes("ship the thing"));
const STAKE = ethers.parseEther("0.1");

async function deploy() {
  const [owner, arbiter, stranger] = await ethers.getSigners();
  const Pact = await ethers.getContractFactory("Pact");
  const pact = await Pact.deploy();
  const deadline = (await time.latest()) + 7 * 24 * 3600;
  return { pact, owner, arbiter, stranger, deadline };
}

async function create(pact, owner, arbiter, deadline, stake = STAKE) {
  await pact.connect(owner).createPact(GOAL, deadline, arbiter.address, { value: stake });
  return 1n;
}

describe("Pact", function () {
  it("creates and stores a pact", async function () {
    const { pact, owner, arbiter, deadline } = await deploy();
    const id = await create(pact, owner, arbiter, deadline);
    const p = await pact.getPact(id);
    expect(p.owner).to.equal(owner.address);
    expect(p.arbiter).to.equal(arbiter.address);
    expect(p.stake).to.equal(STAKE);
    expect(p.state).to.equal(1n); // Active
  });

  it("rejects zero stake, oversize stake, self arbiter, bad deadline", async function () {
    const { pact, owner, arbiter, deadline } = await deploy();
    await expect(pact.createPact(GOAL, deadline, arbiter.address, { value: 0 }))
      .to.be.revertedWithCustomError(pact, "ZeroStake");
    await expect(pact.createPact(GOAL, deadline, arbiter.address, { value: ethers.parseEther("1.1") }))
      .to.be.revertedWithCustomError(pact, "StakeTooLarge");
    await expect(pact.connect(owner).createPact(GOAL, deadline, owner.address, { value: STAKE }))
      .to.be.revertedWithCustomError(pact, "BadArbiter");
    const soon = (await time.latest()) + 60;
    await expect(pact.createPact(GOAL, soon, arbiter.address, { value: STAKE }))
      .to.be.revertedWithCustomError(pact, "BadDeadline");
  });

  it("verify then owner withdraws full stake", async function () {
    const { pact, owner, arbiter, deadline } = await deploy();
    const id = await create(pact, owner, arbiter, deadline);
    await pact.connect(arbiter).verify(id);
    await expect(pact.connect(owner).withdraw(id)).to.changeEtherBalances(
      [owner, pact], [STAKE, -STAKE]
    );
    expect((await pact.getPact(id)).state).to.equal(4n); // Withdrawn
  });

  it("owner cannot withdraw before verification", async function () {
    const { pact, owner, arbiter, deadline } = await deploy();
    const id = await create(pact, owner, arbiter, deadline);
    await expect(pact.connect(owner).withdraw(id))
      .to.be.revertedWithCustomError(pact, "WrongState");
  });

  it("arbiter cannot steal: no withdraw, no burn while active", async function () {
    const { pact, owner, arbiter, deadline } = await deploy();
    const id = await create(pact, owner, arbiter, deadline);
    await expect(pact.connect(arbiter).withdraw(id))
      .to.be.revertedWithCustomError(pact, "NotOwner");
    await expect(pact.connect(arbiter).burn(id))
      .to.be.revertedWithCustomError(pact, "TooEarly");
    await pact.connect(arbiter).verify(id);
    await expect(pact.connect(arbiter).withdraw(id))
      .to.be.revertedWithCustomError(pact, "NotOwner");
  });

  it("stranger cannot verify or reject", async function () {
    const { pact, owner, arbiter, stranger, deadline } = await deploy();
    const id = await create(pact, owner, arbiter, deadline);
    await expect(pact.connect(stranger).verify(id))
      .to.be.revertedWithCustomError(pact, "NotArbiter");
    await expect(pact.connect(stranger).reject(id))
      .to.be.revertedWithCustomError(pact, "NotArbiter");
  });

  it("reject then anyone burns to dead address", async function () {
    const { pact, owner, arbiter, stranger, deadline } = await deploy();
    const id = await create(pact, owner, arbiter, deadline);
    await pact.connect(arbiter).reject(id);
    const before = await ethers.provider.getBalance(DEAD);
    await pact.connect(stranger).burn(id);
    expect(await ethers.provider.getBalance(DEAD)).to.equal(before + STAKE);
    expect((await pact.getPact(id)).state).to.equal(5n); // Burned
  });

  it("expiry plus grace burns; before grace cannot", async function () {
    const { pact, owner, arbiter, stranger, deadline } = await deploy();
    const id = await create(pact, owner, arbiter, deadline);
    await time.increaseTo(deadline + 3600);
    await expect(pact.connect(stranger).burn(id))
      .to.be.revertedWithCustomError(pact, "TooEarly");
    await time.increaseTo(deadline + 3 * 24 * 3600 + 1);
    await pact.connect(stranger).burn(id);
    expect((await pact.getPact(id)).state).to.equal(5n);
  });

  it("verify after grace is too late", async function () {
    const { pact, owner, arbiter, deadline } = await deploy();
    const id = await create(pact, owner, arbiter, deadline);
    await time.increaseTo(deadline + 3 * 24 * 3600 + 1);
    await expect(pact.connect(arbiter).verify(id))
      .to.be.revertedWithCustomError(pact, "TooLate");
  });

  it("double withdraw and double burn fail", async function () {
    const { pact, owner, arbiter, deadline } = await deploy();
    const id = await create(pact, owner, arbiter, deadline);
    await pact.connect(arbiter).verify(id);
    await pact.connect(owner).withdraw(id);
    await expect(pact.connect(owner).withdraw(id))
      .to.be.revertedWithCustomError(pact, "WrongState");
    await expect(pact.burn(id)).to.be.revertedWithCustomError(pact, "WrongState");
  });

  it("verified pact cannot be burned", async function () {
    const { pact, owner, arbiter, deadline } = await deploy();
    const id = await create(pact, owner, arbiter, deadline);
    await pact.connect(arbiter).verify(id);
    await time.increaseTo(deadline + 30 * 24 * 3600);
    await expect(pact.burn(id)).to.be.revertedWithCustomError(pact, "WrongState");
  });

  it("reentrant owner gets paid exactly once", async function () {
    const { pact, owner, arbiter, deadline } = await deploy();
    const Helper = await ethers.getContractFactory("ReentrantOwner");
    const helper = await Helper.deploy(await pact.getAddress());
    await helper.connect(owner).create(GOAL, deadline, arbiter.address, { value: STAKE });
    await pact.connect(arbiter).verify(1n);
    await helper.withdraw();
    expect(await helper.attacked()).to.equal(true);
    expect(await ethers.provider.getBalance(await helper.getAddress())).to.equal(STAKE);
    expect(await ethers.provider.getBalance(await pact.getAddress())).to.equal(0n);
  });

  it("unknown id reverts", async function () {
    const { pact } = await deploy();
    await expect(pact.getPact(99n)).to.be.revertedWithCustomError(pact, "NotFound");
  });
});
