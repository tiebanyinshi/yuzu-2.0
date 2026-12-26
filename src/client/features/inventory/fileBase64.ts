/** 把选的文件读成 base64，不带 data: 前缀（证照、合同扫描件的 PDF）；读不了时抛错，原因直接给人看 */
export const fileBase64 = (file: Blob) =>
  new Promise<string>((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result).replace(/^data:[^,]*,/, ''));
    r.onerror = () => reject(r.error ?? new Error('读不了这个文件'));
    r.readAsDataURL(file);
  });
