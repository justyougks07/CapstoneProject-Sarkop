export const SIM_STORE_ID = 'simulasi-lokal'

const MENU_POOL = [
  { name: 'Nasi Goreng Kampung Sarkop', category: 'DAPUR UTAMA' },
  { name: 'Mie Tek-Tek Spesial', category: 'DAPUR UTAMA' },
  { name: 'Rice Bowl Ayam Sambal Matah', category: 'DAPUR UTAMA' },
  { name: 'Kentang Goreng Truffle', category: 'DAPUR UTAMA' },
  { name: 'Es Kopi Susu Gula Aren', category: 'MINUMAN' },
  { name: 'Americano Single Origin', category: 'MINUMAN' },
  { name: 'Matcha Oat Latte Iced', category: 'MINUMAN' },
  { name: 'Lychee Tea Segar', category: 'MINUMAN' },
  { name: 'Croissant Butter Hangat', category: 'DESSERT' },
  { name: 'Roti Bakar Cokelat Keju', category: 'DESSERT' },
  { name: 'Banana Cake Slice', category: 'DESSERT' },
]

const TABLE_POOL = ['01', '02', '03', '04', '05', '07', '08', '10', null]

/**
 * Membuat 1 pesanan buatan lokal (in-memory) untuk pengujian UI KDS
 * tanpa menulis data apa pun ke Supabase Core maupun Non-Core.
 */
export function createSimulatedOrder(sequence, businessDate) {
  const paddedSeq = String(sequence).padStart(2, '0')
  const transactionCode = `SIM-${String(sequence).padStart(3, '0')}`
  const receiptNumber = `S${paddedSeq}`
  const tableNote = TABLE_POOL[(sequence - 1) % TABLE_POOL.length]

  const itemCount = 2 + (sequence % 3) // 2 hingga 4 item per bill
  const startIdx = ((sequence - 1) * 3) % MENU_POOL.length

  const items = []
  for (let i = 0; i < itemCount; i++) {
    const picked = MENU_POOL[(startIdx + i) % MENU_POOL.length]
    const quantity = i === 0 && sequence % 2 === 0 ? 2 : 1
    items.push({
      store_id: SIM_STORE_ID,
      transaction_code: transactionCode,
      line_number: i + 1,
      item_code: `SIM-ITEM-${startIdx + i + 1}`,
      item_name: picked.name,
      category: picked.category,
      quantity,
      returned_quantity: 0,
      gross_sales: 0,
    })
  }

  const transaction = {
    store_id: SIM_STORE_ID,
    transaction_code: transactionCode,
    receipt_number: receiptNumber,
    business_date: businessDate,
    occurred_at: new Date().toISOString(),
    notes: tableNote,
  }

  return { transaction, items }
}
