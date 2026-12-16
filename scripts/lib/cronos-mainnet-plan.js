import { readFileSync } from 'node:fs';

import { AbiCoder, concat, getAddress, getCreateAddress, id, isHexString, parseUnits, ZeroAddress, ZeroHash } from 'ethers';

const registry = (name) => JSON.parse(
  readFileSync(new URL(`../../deployments/${name}.json`, import.meta.url), 'utf8')
);
const CRONOS = registry('cronos');
const CRONOS_TESTNET = registry('cronos-testnet');

const DEAD_ADDRESS = '0x000000000000000000000000000000000000dEaD';
const DAY = 86_400n;
const xtc = (value) => parseUnits(value, 18);

export const MAINNET_ROUTE_LABEL = 'XTC:CRONOS:25:XITCOIN';

// Every value that is already decided is fixed here and cannot be changed from
// the plan file, which only holds the new addresses and the genesis hash.
export const MAINNET = Object.freeze({
  chainId: 25n,
  routeLabel: MAINNET_ROUTE_LABEL,
  routeId: id(MAINNET_ROUTE_LABEL),
  asset: getAddress(CRONOS.contracts.xtc.proxy),
  treasury: getAddress('0x8515a588723f0b69492eb694d8e9A34CCFd275b1'),
  recoveryAdmin: getAddress(CRONOS.contracts.xtc.governance.timelock.address),
  recoveryAdminDelay: BigInt(CRONOS.contracts.xtc.governance.timelock.min_delay_seconds),
  governanceSafe: getAddress(CRONOS.contracts.xtc.governance.safe.address),
  bootstrapAmount: xtc('41000000'),
  maxReleaseAmount: xtc('1500000000'),
  dailyReleaseLimit: xtc('1500000000'),
  maxDepositAmount: xtc('1500000000'),
  dailyDepositLimit: xtc('1500000000'),
  maxLockedAmount: xtc('5250000000'),
  limitIncreaseDelay: 7n * DAY,
  recoveryDelay: 30n * DAY
});

// Addresses found in the published registries: none of them may hold a bridge
// role on mainnet.
function publishedAddresses(value, found = new Set()) {
  if (typeof value === 'string') {
    if (/^0x[0-9a-fA-F]{40}$/.test(value)) found.add(value.toLowerCase());
  } else if (value && typeof value === 'object') {
    for (const item of Object.values(value)) publishedAddresses(item, found);
  }
  return found;
}
const MAINNET_ADDRESSES = publishedAddresses(CRONOS);
const TESTNET_ADDRESSES = publishedAddresses(CRONOS_TESTNET);

function address(value, label) {
  const text = String(value ?? '');
  let result;
  try {
    if (!/^0x[0-9a-fA-F]{40}$/.test(text)) throw new Error();
    result = getAddress(text);
  } catch {
    throw new Error(`${label} must be a valid EVM address`);
  }
  if (result === ZeroAddress || result === getAddress(DEAD_ADDRESS)) {
    throw new Error(`${label} must not be a zero or dead address`);
  }
  if (TESTNET_ADDRESSES.has(result.toLowerCase())) {
    throw new Error(`${label} is a testnet address`);
  }
  return result;
}

function roleAddress(value, label) {
  const result = address(value, label);
  if (result === MAINNET.treasury || MAINNET_ADDRESSES.has(result.toLowerCase())) {
    throw new Error(`${label} must be a dedicated key, not the treasury or a published contract`);
  }
  return result;
}

function three(values, label) {
  if (!Array.isArray(values) || values.length !== 3) {
    throw new Error(`exactly three ${label}s are required`);
  }
  return Object.freeze(values.map((value, index) => roleAddress(value, `${label} ${index + 1}`)));
}

function onlyFields(input, fields) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new Error('Cronos mainnet deployment plan is required');
  }
  for (const name of Object.keys(input)) {
    if (!fields.includes(name)) throw new Error(`unexpected field in the plan: ${name}`);
  }
}

// The decision signers are named in the first plan too, so that the separation
// between every role is checked before the vault exists.
export function validateMainnetPlan(input) {
  onlyFields(input, ['bridgeSigners', 'guardian', 'decisionSigners', 'vault', 'genesisHash']);
  const bridgeSigners = three(input.bridgeSigners, 'bridge signer');
  const guardian = roleAddress(input.guardian, 'guardian');
  const decisionSigners = three(input.decisionSigners, 'decision signer');
  if (new Set([...bridgeSigners, guardian, ...decisionSigners]).size !== 7) {
    throw new Error('bridge signers, guardian and decision signers must be seven distinct addresses');
  }
  return Object.freeze({ bridgeSigners, guardian, decisionSigners });
}

export function validateMainnetEscrowPlan(input) {
  const plan = validateMainnetPlan(input);
  const vault = roleAddress(input.vault, 'vault');
  if ([...plan.bridgeSigners, plan.guardian, ...plan.decisionSigners].includes(vault)) {
    throw new Error('vault must not be one of the role addresses');
  }
  if (!isHexString(input.genesisHash, 32) || input.genesisHash === ZeroHash) {
    throw new Error('genesis hash must be the SHA-256 of the mainnet genesis, 0x-prefixed');
  }
  return Object.freeze({ ...plan, vault, genesisHash: input.genesisHash.toLowerCase() });
}

export function vaultConstructorArguments(plan) {
  return [
    MAINNET.asset, MAINNET.routeId, [...plan.bridgeSigners], plan.guardian,
    MAINNET.maxReleaseAmount, MAINNET.dailyReleaseLimit,
    MAINNET.maxDepositAmount, MAINNET.dailyDepositLimit, MAINNET.maxLockedAmount,
    true,
    [MAINNET.limitIncreaseDelay, MAINNET.recoveryAdmin, MAINNET.recoveryDelay]
  ];
}

export function escrowConstructorArguments(plan) {
  return [
    MAINNET.asset, plan.vault, MAINNET.treasury, MAINNET.treasury,
    plan.genesisHash, MAINNET.bootstrapAmount, [...plan.decisionSigners]
  ];
}

export function creationData(artifact, args) {
  const inputs = artifact.abi.find((entry) => entry.type === 'constructor').inputs;
  const types = inputs.map(function format(input) {
    return input.type === 'tuple' ? `(${input.components.map(format).join(',')})` : input.type;
  });
  return concat([artifact.bytecode, AbiCoder.defaultAbiCoder().encode(types, args)]);
}

function expect(actual, expected, label) {
  const text = (value) => (Array.isArray(value) ? value.map(String).join(',') : String(value));
  if (text(actual).toLowerCase() !== text(expected).toLowerCase()) {
    throw new Error(`${label}: expected ${text(expected)}, found ${text(actual)}`);
  }
}

// State of Cronos the deployment relies on, read before signing and again when
// checking. The caller gives a Contract constructor bound to its provider.
export async function checkMainnetSurroundings({ provider, contract, plan }) {
  expect((await provider.getNetwork()).chainId, MAINNET.chainId, 'chain ID');
  for (const [name, target] of [['XTC contract', MAINNET.asset], ['recovery admin', MAINNET.recoveryAdmin]]) {
    if ((await provider.getCode(target)) === '0x') throw new Error(`${name} has no code on this chain`);
  }
  const timelock = contract(MAINNET.recoveryAdmin, ['function getMinDelay() view returns (uint256)']);
  const delay = await timelock.getMinDelay();
  if (delay >= MAINNET.limitIncreaseDelay) {
    throw new Error('recovery admin delay must be shorter than the limit increase delay');
  }
  const safe = contract(MAINNET.governanceSafe, ['function getOwners() view returns (address[])']);
  const owners = (await safe.getOwners()).map((owner) => getAddress(owner));
  if ([...plan.bridgeSigners, plan.guardian].some((role) => owners.includes(role))) {
    throw new Error('an owner of the XTC Safe must not be a bridge signer or the guardian');
  }
}

// The creation transaction must carry exactly the reviewed bytecode and the
// expected constructor arguments, sent directly by an account.
export async function checkCreation({ provider, transactionHash, data, label }) {
  const transaction = await provider.getTransaction(transactionHash);
  const receipt = await provider.getTransactionReceipt(transactionHash);
  if (!transaction || !receipt) throw new Error(`${label} creation transaction not found`);
  if (receipt.status !== 1) throw new Error(`${label} creation transaction failed`);
  if (transaction.to !== null) throw new Error(`${label} must be created directly by an account`);
  if (transaction.data.toLowerCase() !== data.toLowerCase()) {
    throw new Error(`${label} was not created with the reviewed bytecode and expected values`);
  }
  return getCreateAddress({ from: transaction.from, nonce: transaction.nonce });
}

async function checkGetters(target, expected, label) {
  for (const [name, value] of Object.entries(expected)) {
    expect(await target[name](), value, `${label} ${name}`);
  }
}

export async function checkVault({ provider, contract, artifact, plan, transactionHash }) {
  await checkMainnetSurroundings({ provider, contract, plan });
  const vaultAddress = await checkCreation({
    provider, transactionHash, label: 'vault',
    data: creationData(artifact, vaultConstructorArguments(plan))
  });
  const vault = contract(vaultAddress, artifact.abi);
  await checkGetters(vault, {
    asset: MAINNET.asset, routeId: MAINNET.routeId, signers: plan.bridgeSigners,
    guardian: plan.guardian, recoveryAdmin: MAINNET.recoveryAdmin,
    maxReleaseAmount: MAINNET.maxReleaseAmount, dailyReleaseLimit: MAINNET.dailyReleaseLimit,
    maxDepositAmount: MAINNET.maxDepositAmount, dailyDepositLimit: MAINNET.dailyDepositLimit,
    maxLockedAmount: MAINNET.maxLockedAmount, limitIncreaseDelay: MAINNET.limitIncreaseDelay,
    recoveryDelay: MAINNET.recoveryDelay, signerSetVersion: 1n, governanceNonce: 0n,
    depositNonce: 0n, recoveryProposalCount: 0n, paused: true
  }, 'vault');
  return vaultAddress;
}

export async function checkEscrow({ provider, contract, artifact, plan, transactionHash }) {
  const escrowAddress = await checkCreation({
    provider, transactionHash, label: 'escrow',
    data: creationData(artifact, escrowConstructorArguments(plan))
  });
  const escrow = contract(escrowAddress, artifact.abi);
  await checkGetters(escrow, {
    asset: MAINNET.asset, permanentVault: plan.vault, refundRecipient: MAINNET.treasury,
    fundingAccount: MAINNET.treasury, genesisHash: plan.genesisHash,
    expectedAmount: MAINNET.bootstrapAmount, signers: plan.decisionSigners,
    decisionNonce: 0n, state: 0n, fundedAt: 0n
  }, 'escrow');
  return escrowAddress;
}
