import { describe, expect, it } from 'vitest';
import { pictureFit } from '../components/viewer/BannerFace';
import { cleanTrxId, looksLikeTrxId, trxIdProblem } from './trxId';

describe('Fix 177: what a TrxID looks like', () => {
  it('accepts IDs of the real shape', () => {
    for (const id of ['EA15MRY5F7', 'DL31ABCDE2', '9AK2XYZ1AB']) expect(looksLikeTrxId('bkash', id)).toBe(true);
    for (const id of ['000GWFYW', '76FTYVCE', '000GSLMO', '76FOGOYX']) expect(looksLikeTrxId('nagad', id)).toBe(true);
  });

  it('accepts one copied with what stands around it', () => {
    expect(cleanTrxId(' TrxID : ea15mry5f7 ')).toBe('EA15MRY5F7');
    expect(cleanTrxId('#76ftyvce')).toBe('76FTYVCE');
    expect(cleanTrxId('TxnID: 76FTYVCE.')).toBe('76FTYVCE');
    expect(trxIdProblem('bkash', 'TrxID EA15MRY5F7')).toBeNull();
  });

  it('stops made-up words, phone numbers and the other wallet', () => {
    for (const id of ['abc', 'AAAAAAAAAA', '1234567890', '01712345678', 'EA15MRY5F', 'EA15MRY5F77', 'EA15MRY5আ7']) {
      expect(looksLikeTrxId('bkash', id)).toBe(false);
    }
    expect(looksLikeTrxId('nagad', '00000000')).toBe(false);
    expect(looksLikeTrxId('nagad', 'EA15MRY5F7')).toBe(false);
    expect(trxIdProblem('nagad', '  ')).toBe('Transaction ID is required');
    expect(trxIdProblem('bkash', 'paid')).toBe("This doesn't look like a bKash TrxID. Copy it from your bKash message and paste it here.");
  });
});

describe('Fix 177: a banner picture and its card', () => {
  it('long ones share one lower shape, so no bars', () => {
    for (const [w, h] of [[1200, 460], [1200, 480], [1200, 624], [1400, 533]]) expect(pictureFit(w, h)).toEqual({ kind: 'long', shape: 2.5 });
    expect(pictureFit(1600, 400)).toEqual({ kind: 'long', shape: 4 });
  });
  it('the right size fills the tall card; a square is shown whole', () => {
    expect(pictureFit(1320, 860).kind).toBe('fill');
    expect(pictureFit(1000, 1000).kind).toBe('whole');
  });
});
