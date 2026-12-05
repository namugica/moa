function fieldValue(field) {
  return String(field?.formatted?.value ?? field?.text ?? '').trim();
}

function parseAmount(field) {
  const raw = fieldValue(field);
  const normalized = raw.replace(/[^\d]/g, '');
  const value = Number(normalized);
  return Number.isSafeInteger(value) && value > 0 && value <= 1_000_000_000 ? value : '';
}

function parseDate(field) {
  const formatted = field?.formatted || {};
  const parts = [formatted.year, formatted.month, formatted.day].map(value => String(value ?? '').trim());
  let year = parts[0], month = parts[1], day = parts[2];
  if (!parts.every(value => /^\d+$/.test(value))) {
    const match = String(field?.text || '').match(/(20\d{2})\s*[./년-]\s*(\d{1,2})\s*[./월-]\s*(\d{1,2})/);
    if (!match) return '';
    [, year, month, day] = match;
  }
  const date = new Date(Number(year), Number(month) - 1, Number(day));
  if (date.getFullYear() !== Number(year) || date.getMonth() !== Number(month) - 1 || date.getDate() !== Number(day)) return '';
  return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

export function parseClovaReceiptResponse(payload) {
  const image = payload?.images?.[0];
  const result = image?.inferResult === 'SUCCESS' ? image.receipt?.result : null;
  if (!result) return { title: '', amount: '', spent_on: '', confidence: 0, amountConfidence: 'low', provider: 'clova' };

  const total = [result.totalPrice?.price, result.totalPrice?.creditCardPrice]
    .find(field => parseAmount(field));
  const amount = parseAmount(total);
  const confidence = Math.round(Math.max(0, Math.min(1, Number(total?.confidenceScore) || 0)) * 100);
  return {
    title: fieldValue(result.storeInfo?.name),
    amount,
    spent_on: parseDate(result.paymentInfo?.date),
    confidence,
    amountConfidence: amount && confidence >= 70 ? 'high' : 'low',
    provider: 'clova'
  };
}
