const { ethers, network } = require("hardhat");

async function main() {
  if (network.name !== "monadTestnet") {
    throw new Error("Refusing to deploy anywhere except Monad testnet for this MVP.");
  }
  const [deployer] = await ethers.getSigners();
  if (!deployer) throw new Error("Set DEPLOYER_PRIVATE_KEY in your environment first. Never commit it.");
  const balance = await ethers.provider.getBalance(deployer.address);
  console.log("Deployer:", deployer.address);
  console.log("Balance:", ethers.formatEther(balance), "MON");
  if (balance === 0n) throw new Error("No testnet MON. Fund this address at https://faucet.monad.xyz then rerun.");
  const Pact = await ethers.getContractFactory("Pact");
  const pact = await Pact.deploy();
  await pact.waitForDeployment();
  console.log("Pact deployed:", await pact.getAddress());
  console.log("Next: put this address in web/config.js as CONTRACT_ADDRESS and redeploy the frontend.");
}

main().catch((e) => { console.error(e); process.exit(1); });
