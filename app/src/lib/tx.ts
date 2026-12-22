import { useEffect, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { type Abi, type Address, type Hash, isAddressEqual, parseEventLogs } from 'viem';
import { useConfig, useConnection, useSwitchChain, useWriteContract } from 'wagmi';
import { getPublicClient, waitForTransactionReceipt } from 'wagmi/actions';
import type { ChainId } from '../config';
import type { Key } from '../i18n';
import { errMsg } from './format';

export type TxState =
  | { status: 'idle' }
  | { status: 'wallet' }
  | { status: 'mining'; hash: Hash }
  | { status: 'done'; hash: Hash }
  | { status: 'error'; message: string; key?: Key };

/**
 * The on-chain effect a transaction must produce to count as done: an event emitted by `address`.
 * A receipt with status "success" is not enough: a cancelled or replaced transaction also has one.
 */
export type TxExpect = {
  address: Address;
  abi: Abi;
  eventName: string;
  match?: (args: Record<string, unknown>) => boolean;
};

/** Throw from a `send` function to show a translated error instead of the raw message. */
export class TxFailure extends Error {
  constructor(readonly key: Key) {
    super(key);
  }
}

/**
 * `useWriteContract` with a gas margin. A node estimates gas in the latest block's time, so an owner
 * action sent right after another one (same block time) is estimated without the cost of updating
 * `lastPing`, and the CREATE in `setMessage` amplifies the gap. Wallets that send the raw estimate
 * would then run out of gas. If the estimate itself fails, the wallet estimates and shows the error.
 * Base Account is left alone: its bundler sets the limits, and an extra round trip before its
 * signing popup could get the popup blocked.
 */
export function useWrite() {
  const config = useConfig();
  const connection = useConnection();
  const write = useWriteContract();
  const mutateAsync: typeof write.mutateAsync = async (params, options) => {
    let gas = params.gas;
    if (gas === undefined && connection.connector?.type !== 'baseAccount') {
      try {
        const client = getPublicClient(config, { chainId: (params.chainId ?? connection.chainId) as ChainId });
        const estimate = await client!.estimateContractGas({
          ...params,
          account: params.account ?? connection.address,
        } as Parameters<NonNullable<typeof client>['estimateContractGas']>[0]);
        gas = estimate + estimate / 5n + 10_000n;
      } catch {
        gas = undefined;
      }
    }
    return write.mutateAsync({ ...params, gas } as typeof params, options);
  };
  return { ...write, mutateAsync };
}

/**
 * Runs one transaction: switches the wallet to the right chain, sends, waits for the receipt,
 * checks that the expected event is there, then refreshes every on-chain query on the page.
 */
export function useTx(chainId: ChainId) {
  const config = useConfig();
  const connection = useConnection();
  const switchChain = useSwitchChain();
  const queryClient = useQueryClient();
  const [state, setState] = useState<TxState>({ status: 'idle' });

  // A result shown for one account must not stay on screen for another.
  useEffect(() => {
    setState((s) => (s.status === 'done' || s.status === 'error' ? { status: 'idle' } : s));
  }, [connection.address, chainId]);

  async function run(send: () => Promise<Hash>, expect?: TxExpect) {
    setState({ status: 'wallet' });
    try {
      if (!connection.isConnected) throw new Error('Wallet not connected');
      if (connection.chainId !== chainId) await switchChain.mutateAsync({ chainId });
      const hash = await send();
      setState({ status: 'mining', hash });

      let replacement: 'cancelled' | 'replaced' | 'repriced' | undefined;
      const receipt = await waitForTransactionReceipt(config, {
        hash,
        chainId,
        onReplaced: (r) => {
          replacement = r.reason;
        },
      });
      // A speed-up keeps the same call; a cancellation or a different call never counts.
      if (replacement === 'cancelled' || replacement === 'replaced') throw new TxFailure('tx_cancelled');
      if (receipt.status !== 'success') throw new Error('Transaction reverted');

      if (expect) {
        const logs = parseEventLogs({ abi: expect.abi, logs: receipt.logs }).filter(
          (l) =>
            l.eventName === expect.eventName &&
            isAddressEqual(l.address, expect.address) &&
            (!expect.match || expect.match(l.args as Record<string, unknown>)),
        );
        if (logs.length === 0) throw new TxFailure('tx_no_effect');
      }

      setState({ status: 'done', hash: receipt.transactionHash });
      await queryClient.invalidateQueries();
      return receipt;
    } catch (e) {
      setState(e instanceof TxFailure ? { status: 'error', message: e.key, key: e.key } : { status: 'error', message: errMsg(e) });
      await queryClient.invalidateQueries();
      return undefined;
    }
  }

  return { state, run, busy: state.status === 'wallet' || state.status === 'mining' };
}
