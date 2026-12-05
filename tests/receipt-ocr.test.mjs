import test from 'node:test';
import assert from 'node:assert/strict';
import { parseReceiptText } from '../receipt-ocr.mjs';
import { parseClovaReceiptResponse } from '../receipt-ocr-clova.mjs';

test('Korean receipt total and date are parsed with high confidence', () => {
  const result = parseReceiptText('우리마트\n출력일시: 2025-12-26 20:09\n합계액: 3,560원\n승인번호: 66415935');
  assert.equal(result.title, '우리마트');
  assert.equal(result.amount, 3560);
  assert.equal(result.amountConfidence, 'high');
  assert.equal(result.spent_on, '2025-12-26');
});

test('total value on the next line is selected over tax and item prices', () => {
  const result = parseReceiptText('당근 1,980원\n부가세 600원\n결제 금액\n3,560원');
  assert.equal(result.amount, 3560);
  assert.equal(result.amountConfidence, 'high');
});

test('identifiers and tax alone are not treated as the expense amount', () => {
  const result = parseReceiptText('전화번호 043-277-3700\n승인번호 66415935\n부가세 600원');
  assert.equal(result.amount, '');
  assert.equal(result.amountConfidence, 'low');
});

test('English receipt total labels remain supported', () => {
  const result = parseReceiptText('NORTHSTAR MARKET\nTOTAL 5,750\n2024-04-12');
  assert.equal(result.amount, 5750);
  assert.equal(result.amountConfidence, 'high');
  assert.equal(result.spent_on, '2024-04-12');
});

test('CLOVA receipt fields map the merchant, total amount and purchase date', () => {
  const result = parseClovaReceiptResponse({ images: [{
    inferResult: 'SUCCESS',
    receipt: { result: {
      storeInfo: { name: { text: '우리마트', formatted: { value: '우리마트' }, confidenceScore: 0.95 } },
      paymentInfo: { date: { text: '2026.12.05', formatted: { year: '2026', month: '12', day: '05' }, confidenceScore: 0.93 } },
      totalPrice: { price: { text: '3,560', formatted: { value: '3560' }, keyText: '받을금액', confidenceScore: 0.89 } }
    } }
  }] });
  assert.deepEqual(result, {
    title: '우리마트', amount: 3560, spent_on: '2026-12-05',
    confidence: 89, amountConfidence: 'high', provider: 'clova'
  });
});

test('CLOVA falls back to the credit-card total when the primary total is empty', () => {
  const result = parseClovaReceiptResponse({ images: [{
    inferResult: 'SUCCESS',
    receipt: { result: { totalPrice: {
      price: { text: '', formatted: { value: '' }, confidenceScore: 0 },
      creditCardPrice: { text: '8,900', formatted: { value: '8900' }, confidenceScore: 0.88 }
    } } }
  }] });
  assert.equal(result.amount, 8900);
  assert.equal(result.amountConfidence, 'high');
});

test('CLOVA response does not mistake a failed receipt or tax amount for the total', () => {
  const failed = parseClovaReceiptResponse({ images: [{ inferResult: 'FAILURE' }] });
  assert.equal(failed.amount, '');
  assert.equal(failed.amountConfidence, 'low');
  const noTotal = parseClovaReceiptResponse({ images: [{
    inferResult: 'SUCCESS',
    receipt: { result: { taxPrice: { price: { text: '300' } } } }
  }] });
  assert.equal(noTotal.amount, '');
  assert.equal(noTotal.amountConfidence, 'low');
});
