// Prepares and checks the Cronos mainnet bridge vault and bootstrap escrow.
// It never reads a key and never sends a transaction.
//   node scripts/cronos-mainnet-deployment.js prepare vault  PLAN OUTPUT
//   node scripts/cronos-mainnet-deployment.js check   vault  PLAN VAULT_TX
//   node scripts/cronos-mainnet-deployment.js prepare escrow PLAN OUTPUT VAULT_TX
//   node scripts/cronos-mainnet-deployment.js check   escrow PLAN VAULT_TX ESCROW_TX
import { readFile, writeFile } from 'node:fs/promises';

import { Contract, JsonRpcProvider, keccak256 } from 'ethers';
import hre from 'hardhat';

import {
  MAINNET, checkEscrow, checkMainnetSurroundings, checkVault, creationData,
  escrowConstructorArguments, validateMainnetEscrowPlan, validateMainnetPlan, vaultConstructorArguments
} from './lib/cronos-mainnet-plan.js';

const [action, kind, planFile, ...rest] = process.argv.slice(2);
const expectedArguments = { 'prepare vault': 1, 'check vault': 1, 'prepare escrow': 2, 'check escrow': 2 };
if (!planFile || rest.length !== expectedArguments[`${action} ${kind}`]) {
  throw new Error('usage: (prepare|check) (vault|escrow) PLAN ... (see docs/MAINNET_DEPLOYMENT.md)');
}
const rpcUrl = String(process.env.CRONOS_MAINNET_RPC_URL ?? '').trim();
if (!rpcUrl) throw new Error('CRONOS_MAINNET_RPC_URL is required');

await hre.tasks.getTask('compile').run({ noTests: true });
const provider = new JsonRpcProvider(rpcUrl);
const contract = (target, abi) => new Contract(target, abi, provider);
const input = JSON.parse(await readFile(planFile, 'utf8'));
const plan = kind === 'escrow' ? validateMainnetEscrowPlan(input) : validateMainnetPlan(input);
const vaultArtifact = await hre.artifacts.readArtifact('CronosBridgeVault');
const escrowArtifact = await hre.artifacts.readArtifact('CronosBootstrapEscrow');

async function prepare(data, output) {
  // Runs the constructor on current mainnet state: a refused value stops here.
  const gas = await provider.estimateGas({ from: MAINNET.treasury, data });
  const transaction = { chainId: Number(MAINNET.chainId), to: null, value: '0x0', data };
  await writeFile(output, `${JSON.stringify(transaction, null, 2)}\n`, { flag: 'wx', mode: 0o600 });
  console.log(`unsigned_transaction=${output}`);
  console.log(`creation_data_keccak256=${keccak256(data)}`);
  console.log(`estimated_gas=${gas}`);
}

async function existingVault(transactionHash) {
  const found = await checkVault({ provider, contract, artifact: vaultArtifact, plan, transactionHash });
  if (kind === 'escrow' && found !== plan.vault) throw new Error('the plan names another vault');
  return found;
}

try {
  if (kind === 'vault' && action === 'prepare') {
    await checkMainnetSurroundings({ provider, contract, plan });
    await prepare(creationData(vaultArtifact, vaultConstructorArguments(plan)), rest[0]);
  } else if (kind === 'vault') {
    console.log(`bridge_vault=${await existingVault(rest[0])}`);
    console.log('cronos_mainnet_vault_check=OK');
  } else if (action === 'prepare') {
    await existingVault(rest[1]);
    await prepare(creationData(escrowArtifact, escrowConstructorArguments(plan)), rest[0]);
  } else {
    await existingVault(rest[0]);
    const escrow = await checkEscrow({
      provider, contract, artifact: escrowArtifact, plan, transactionHash: rest[1]
    });
    console.log(`bootstrap_escrow=${escrow}`);
    console.log('cronos_mainnet_escrow_check=OK');
  }
} finally {
  provider.destroy();
}
