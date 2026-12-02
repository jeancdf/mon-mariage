import { ArgumentsHost, Catch, ExceptionFilter, HttpStatus } from '@nestjs/common';
import { QueryFailedError } from 'typeorm';

interface ErrorResponse {
  status(code: number): { json(body: unknown): void };
}

@Catch(QueryFailedError)
export class DatabaseErrorFilter implements ExceptionFilter {
  catch(exception: QueryFailedError, host: ArgumentsHost): void {
    const code = (exception.driverError as { code?: string } | undefined)?.code;
    const response = host.switchToHttp().getResponse<ErrorResponse>();

    if (code === '22P02') {
      response.status(HttpStatus.BAD_REQUEST).json({
        statusCode: HttpStatus.BAD_REQUEST,
        message: 'Identifiant ou format de donnée invalide.',
        error: 'Bad Request',
      });
      return;
    }

    if (code === '22003') {
      response.status(HttpStatus.BAD_REQUEST).json({
        statusCode: HttpStatus.BAD_REQUEST,
        message: 'Valeur numérique hors limites.',
        error: 'Bad Request',
      });
      return;
    }

    if (code === '22007' || code === '22008') {
      response.status(HttpStatus.BAD_REQUEST).json({
        statusCode: HttpStatus.BAD_REQUEST,
        message: 'Date ou heure invalide.',
        error: 'Bad Request',
      });
      return;
    }

    response.status(HttpStatus.INTERNAL_SERVER_ERROR).json({
      statusCode: HttpStatus.INTERNAL_SERVER_ERROR,
      message: 'Erreur interne du serveur.',
      error: 'Internal Server Error',
    });
  }
}
