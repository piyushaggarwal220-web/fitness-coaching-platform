/** Supabase/PostgREST returns at most this many rows unless the query is paged. */
export const SUPABASE_PAGE_SIZE = 1000

const MAX_PAGES = 50

/**
 * Read every matching row. A single unpaged select silently stops at 1000,
 * which drops later coach clients from attention lists.
 */
export async function fetchAllRows<T>(
  loadPage: (
    from: number,
    to: number
  ) => PromiseLike<{ data: T[] | null; error: { message: string } | null }>
): Promise<{ data: T[]; error: string | null }> {
  const rows: T[] = []
  for (let page = 0; page < MAX_PAGES; page += 1) {
    const from = page * SUPABASE_PAGE_SIZE
    const to = from + SUPABASE_PAGE_SIZE - 1
    const { data, error } = await loadPage(from, to)
    if (error) return { data: rows, error: error.message }
    const batch = data ?? []
    rows.push(...batch)
    if (batch.length < SUPABASE_PAGE_SIZE) return { data: rows, error: null }
  }
  return { data: rows, error: 'Too many rows to load.' }
}
