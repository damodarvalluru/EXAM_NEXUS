import QRCode from 'qrcode';

export interface QrMatrix {
  size: number;
  data: Uint8Array;
}

/** Generate a real, scannable ISO/IEC 18004 QR code as inline SVG markup. */
export async function generateQrSvg(content: string, margin = 2): Promise<string> {
  return QRCode.toString(content, {
    type: 'svg',
    errorCorrectionLevel: 'M',
    margin,
    width: 192,
  });
}

/** Generate a real QR module matrix for embedding crisp vector squares in PDFs. */
export function generateQrMatrix(content: string): QrMatrix {
  const qr = QRCode.create(content, { errorCorrectionLevel: 'M' });
  return { size: qr.modules.size, data: qr.modules.data };
}
