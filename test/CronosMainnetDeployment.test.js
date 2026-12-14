import { expect } from 'chai';
import { artifacts, network } from 'hardhat';

import {
  MAINNET, checkEscrow, checkMainnetSurroundings, checkVault, creationData,
  escrowConstructorArguments, validateMainnetEscrowPlan, validateMainnetPlan, vaultConstructorArguments
} from '../scripts/lib/cronos-mainnet-plan.js';

const { ethers } = await network.create({ override: { chainId: 25 } });

async function rejected(promise, message) {
  let error;
  try { await promise; } catch (caught) { error = caught; }
  expect(error?.message ?? 'accepted').to.contain(message);
}

describe('Cronos mainnet deployment controls', function () {
  const role = (digit) => `0x${String(digit).repeat(40)}`;
  const genesisHash = `0x${'ab'.repeat(32)}`;
  const input = (overrides = {}) => ({
    bridgeSigners: [role(1), role(2), role(3)],
    guardian: role(4),
    decisionSigners: [role(5), role(6), role(7)],
    ...overrides
  });
  const provider = ethers.provider;
  const contract = (target, abi) => new ethers.Contract(target, abi, provider);
  let deployer;
  let vaultArtifact;
  let escrowArtifact;

  async function installView(target, returned) {
    // Runtime code that answers every call with the given bytes.
    const size = ethers.dataLength(returned);
    const header = `0x61${size.toString(16).padStart(4, '0')}80600c6000396000f3`;
    await provider.send('hardhat_setCode', [target, ethers.concat([header, returned])]);
  }
  const encode = (types, values) => ethers.AbiCoder.defaultAbiCoder().encode(types, values);
  const send = async (data) => (await deployer.sendTransaction({ data })).hash;

  before(async function () {
    [deployer] = await ethers.getSigners();
    vaultArtifact = await artifacts.readArtifact('CronosBridgeVault');
    escrowArtifact = await artifacts.readArtifact('CronosBootstrapEscrow');
    await installView(MAINNET.asset, encode(['uint256'], [18]));
    await installView(MAINNET.recoveryAdmin, encode(['uint256'], [MAINNET.recoveryAdminDelay]));
    await installView(MAINNET.governanceSafe, encode(['address[]'], [[role(8), role(9)]]));
  });

  it('pins the decided mainnet values', function () {
    expect(MAINNET.chainId).to.equal(25n);
    expect(MAINNET.asset.toLowerCase()).to.equal('0xe45fe733bc8617fa6dac8437fc44b5fffa949991');
    expect(MAINNET.routeId).to.equal('0x06ea306c4bcbb00ceb2c987f7cc99800b5eef7b11990107f0a877f84811ff890');
    expect(MAINNET.bootstrapAmount).to.equal(ethers.parseEther('41000000'));
    expect(MAINNET.maxLockedAmount).to.be.greaterThan(MAINNET.bootstrapAmount);
    expect(MAINNET.recoveryAdminDelay).to.be.lessThan(MAINNET.limitIncreaseDelay);
  });

  it('refuses reused, shared or malformed addresses and unknown fields', function () {
    const refuse = (overrides, message) =>
      expect(() => validateMainnetPlan(input(overrides))).to.throw(message);
    refuse({ guardian: role(1) }, 'seven distinct');
    refuse({ decisionSigners: [role(1), role(6), role(7)] }, 'seven distinct');
    refuse({ bridgeSigners: [role(1), role(2)] }, 'exactly three');
    refuse({ guardian: undefined }, 'valid EVM address');
    refuse({ guardian: ethers.ZeroAddress }, 'zero or dead');
    refuse({ guardian: '0x8c88dC1A17e5aaC97C5132D3daeb951e974D8368' }, 'testnet address');
    refuse({ guardian: '0x58A4cC32983B6d99873dc55297315F4a57D76928' }, 'testnet address');
    refuse({ guardian: MAINNET.treasury }, 'dedicated key');
    refuse({ guardian: MAINNET.recoveryAdmin }, 'dedicated key');
    refuse({ maxLockedAmount: '1' }, 'unexpected field');
    expect(() => validateMainnetEscrowPlan(input({ vault: role(1), genesisHash })))
      .to.throw('role addresses');
    expect(() => validateMainnetEscrowPlan(input({ vault: role(9) })))
      .to.throw('genesis hash');
  });

  it('refuses another chain and a Safe owner as bridge signer', async function () {
    const other = await network.create();
    await rejected(checkMainnetSurroundings({
      provider: other.ethers.provider, contract, plan: validateMainnetPlan(input())
    }), 'chain ID');
    await rejected(checkMainnetSurroundings({
      provider, contract, plan: validateMainnetPlan(input({ guardian: role(8) }))
    }), 'owner of the XTC Safe');
  });

  it('accepts the exact vault and escrow and refuses any difference', async function () {
    const plan = validateMainnetPlan(input());
    const args = vaultConstructorArguments(plan);
    const vaultTx = await send(creationData(vaultArtifact, args));
    const check = (transactionHash, value = plan) =>
      checkVault({ provider, contract, artifact: vaultArtifact, plan: value, transactionHash });
    const vault = await check(vaultTx);
    expect(await provider.getCode(vault)).to.not.equal('0x');

    await rejected(check(vaultTx, validateMainnetPlan(input({ guardian: role('a') }))), 'reviewed bytecode');
    const raised = [...args];
    raised[8] = args[8] + 1n;
    await rejected(check(await send(creationData(vaultArtifact, raised))), 'reviewed bytecode');
    const open = [...args];
    open[9] = false;
    await rejected(check(await send(creationData(vaultArtifact, open))), 'reviewed bytecode');
    await rejected(check(ethers.ZeroHash), 'not found');

    await provider.send('hardhat_impersonateAccount', [plan.guardian]);
    await provider.send('hardhat_setBalance', [plan.guardian, '0xde0b6b3a7640000']);
    const guardian = await ethers.getSigner(plan.guardian);

    const escrowPlan = validateMainnetEscrowPlan(input({ vault, genesisHash }));
    const escrowTx = await send(creationData(escrowArtifact, escrowConstructorArguments(escrowPlan)));
    const checkIt = (value) =>
      checkEscrow({ provider, contract, artifact: escrowArtifact, plan: value, transactionHash: escrowTx });
    expect(await provider.getCode(await checkIt(escrowPlan))).to.not.equal('0x');
    await rejected(checkIt(validateMainnetEscrowPlan(
      input({ vault, genesisHash: `0x${'cd'.repeat(32)}` })
    )), 'reviewed bytecode');

    await (await new ethers.Contract(vault, vaultArtifact.abi, guardian).unpause()).wait();
    await rejected(check(vaultTx), 'vault paused');
  });
});
