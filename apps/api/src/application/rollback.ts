export class Rollback<T> extends Error {
  readonly carried: T;
  constructor(carried: T) {
    super("transaction rolled back by a typed refusal");
    this.carried = carried;
  }
  static async through<R>(
    db: { transaction: (run: (tx: unknown) => Promise<R>) => Promise<R> },
    run: (tx: unknown) => Promise<R>,
  ): Promise<R> {
    try {
      return await db.transaction(run);
    } catch (error) {
      if (error instanceof Rollback) return error.carried;
      throw error;
    }
  }
}
