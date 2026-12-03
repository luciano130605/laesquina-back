/** Error con código HTTP y un mensaje que se le puede mostrar al usuario. */
export class HttpError extends Error {
  constructor(
    public status: number,
    message: string,
    /** Código para que el front reaccione (ej. `demo`: abrir "Creá tu cuenta"). */
    public code?: string,
  ) {
    super(message)
  }
}

export const badRequest = (msg: string) => new HttpError(400, msg)
export const notFound = (msg: string) => new HttpError(404, msg)
export const conflict = (msg: string) => new HttpError(409, msg)
