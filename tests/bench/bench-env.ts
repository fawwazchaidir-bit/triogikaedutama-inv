// Benchmark SELALU memakai BENCH_DATABASE_URL — database sekali pakai yang boleh dikosongkan. Tidak pernah DATABASE_URL/TEST_DATABASE_URL.
import "dotenv/config";

const url = process.env.BENCH_DATABASE_URL;
if (!url) throw new Error("BENCH_DATABASE_URL belum diatur (jalankan lewat `npm run bench:accrual`)");
const name = new URL(url).pathname.replace(/^\//, "");
if (!/bench/i.test(name) || /prod/i.test(url)) throw new Error(`BENCH_DATABASE_URL harus menunjuk database benchmark (nama memuat "bench"), bukan "${name}" — dibatalkan`);
process.env.DATABASE_URL = url;
process.env.INTEGRATION_MASTER_KEY ??= "integration-test-master-key-0123456789abcdef";
process.env.DATA_ENCRYPTION_KEY ??= "test-data-encryption-key-0123456789abcdef-xyz";
