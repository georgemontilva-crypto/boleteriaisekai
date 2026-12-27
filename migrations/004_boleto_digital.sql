-- Plantilla visual de cada tipo de boleto. El arte vive en el almacén; aquí van su lugar y la posición del QR y los datos.
CREATE TABLE ticket_templates (
  ticket_type_id uuid PRIMARY KEY REFERENCES ticket_types,
  art_key text,
  art_width int,
  art_height int,
  layout jsonb NOT NULL,
  updated_by uuid NOT NULL REFERENCES users,
  updated_at timestamptz NOT NULL,
  CHECK ((art_key IS NULL) = (art_width IS NULL) AND (art_key IS NULL) = (art_height IS NULL))
);
-- Si se corta la señal al confirmar, el teléfono repite la misma petición y no parece un segundo intento de entrar
ALTER TABLE check_ins ADD COLUMN request_id uuid;
