import { Entity, PrimaryGeneratedColumn, Column } from 'typeorm';

@Entity('maquinaria')
export class Maquinaria {

  @PrimaryGeneratedColumn({ name: 'id_maquinaria' })
  id_maquinaria: number;

  @Column({ type: 'int' })
  id_tipo_de_adquisicion: number;

  @Column({ type: 'int' })
  numero_activo: number;

  @Column({ type: 'varchar', length: 255 })
  numero_serie: string;

  @Column({ type: 'int' })
  id_marca: number;

  @Column({ type: 'int' })
  id_modelo: number;

  @Column({ type: 'int' })
  anio: number;

  @Column({ type: 'int', nullable: true })
  tipo_maquinaria_id: number | null;

  @Column({ type: 'varchar', length: 20, nullable: true })
  placas: string | null;

  // Texto libre; absorbe lo que antes iba en descripcion
  @Column({ type: 'text', nullable: true })
  especificacion: string | null;

  // Ubicación actual de la maquinaria (texto libre, ej. "Zaragoza, S.L.P.")
  @Column({ type: 'varchar', length: 100, nullable: true })
  ubicacion: string | null;

  @Column({ type: 'text' })
  descripcion: number;

  @Column({ type: 'varchar', length: 255, nullable: true })
  nombre: string | null;

  @Column({ type: 'text', nullable: true })
  documentos: string;

  @Column({ type: 'decimal', precision: 15, scale: 2, nullable: true })
  valor_compra: number;

  @Column({ type: 'decimal', precision: 15, scale: 2, nullable: true })
  importe_con_iva: number;

  @Column({ type: 'decimal', precision: 15, scale: 2, nullable: true })
  importe_sin_iva: number;

  @Column({ type: 'date', nullable: true })
  fecha_de_adquisicion: Date;

  @Column({ type: 'int', nullable: true })
  plazo: number;

  @Column({ type: 'decimal', precision: 15, scale: 2, nullable: true })
  pago_mensual: number;

  // Fecha en que empiezan los pagos del leasing
  @Column({ type: 'date', nullable: true })
  fecha_inicio_pago: Date | null;

  @Column({ type: 'int', nullable: true })
  id_arrendador: number;

  @Column({ type: 'decimal', precision: 15, scale: 2, nullable: true })
  monto_renta_mensual: number;

  @Column({ type: 'timestamp', default: () => 'CURRENT_TIMESTAMP' })
  created_at: Date;

  @Column({ type: 'timestamp', default: () => 'CURRENT_TIMESTAMP', onUpdate: 'CURRENT_TIMESTAMP' })
  updated_at: Date;

  // Datos para pagos de maquinaria
  @Column({ type: 'varchar', length: 100, nullable: true })
  numero_de_contrato: string | null;

  // Póliza de seguro del activo
  @Column({ type: 'varchar', length: 255, nullable: true })
  aseguradora: string | null;

  @Column({ type: 'varchar', length: 100, nullable: true })
  numero_poliza: string | null;

  @Column({ type: 'date', nullable: true })
  fecha_inicio_poliza: Date | null;

  @Column({ type: 'date', nullable: true })
  fecha_fin_poliza: Date | null;

  // Costo de la póliza (texto: puede ser monto, "Financiado en letra", "Gratis 1er. año", etc.)
  @Column({ type: 'varchar', length: 255, nullable: true })
  costo_poliza: string | null;

  // PDF de la póliza de seguro (nombre del archivo en uploads/activos/<numero_serie>/)
  @Column({ type: 'varchar', length: 255, nullable: true })
  documento_poliza: string | null;
}
