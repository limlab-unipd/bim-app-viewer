export type ReportIfcIssue = (message: string) => void

// A bad entity may reject an entire batch. Split only failed batches and keep readable entities.
export async function readIfcBatch<T>(
    ids: number[],
    load: (ids: number[]) => Promise<T[]>,
    context: string,
    report: ReportIfcIssue,
    required = false,
): Promise<T[]> {
    if (!ids.length) return []

    let succeeded = false
    let firstError: unknown
    const records: T[] = []
    async function read(batch: number[]): Promise<void> {
        try {
            const result = await load(batch)
            for (const record of result) records.push(record)
            succeeded = true
        } catch (error) {
            firstError ??= error
            if (batch.length === 1) {
                report(`${context} #${batch[0]}`)
                return
            }
            const middle = Math.floor(batch.length / 2)
            await read(batch.slice(0, middle))
            await read(batch.slice(middle))
        }
    }

    await read(ids)
    if (required && !succeeded) throw new Error(`${context} could not be read`, { cause: firstError })
    return records
}
