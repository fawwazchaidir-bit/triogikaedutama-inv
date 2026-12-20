-- P0-2 (audit B-04): dua aturan yang sebelumnya hanya ada di service dipindah juga ke trigger, agar satu baris di luar pagar tidak dapat
-- membuat mesin akrual menyusun buku dengan diagnostik galat. Aditif: fungsi & trigger BARU pada tabel modul akrual (prepaid_schedules,
-- vendor_bill_payments); trigger lama tidak diubah. Hanya MENOLAK.

-- ───────────────────────────── 1. Amortisasi prabayar sebelum suatu tanggal (meniru mesin, §5.1) ─────────────────────────────
-- Murni (tanpa tabel): dipakai trigger lewat pembungkus `prepaid_amortized_before`, dan diuji fuzz terhadap mesin TypeScript
-- (`planPrepaid` + `LineRecognizer`). Rumus segmen: ⌊sisa × hariSegmen / sisaHari⌋, segmen terakhir mengambil sisa; segmen dipotong pada
-- akhir bulan dan pada S−1. Garis waktu versi: versi pertama berlaku sejak tanggal entri; versi berikutnya sejak max(effectiveFrom, tanggal entri);
-- pada setiap tanggal berlaku seq TERBESAR yang sudah efektif. Pada perubahan: sisa += (nominal baru − nominal lama), dibatasi ≥ 0 (perlakuan aman
-- mesin, diagnostik PREPAID_BELOW_AMORTIZED), lalu disebar atas hari manfaat ≥ tanggal perubahan (manfaat sudah berakhir → dibebankan seluruhnya).
-- Hasil = nominal versi yang berlaku sehari sebelum `p_at` − sisa ditangguhkan sehari sebelum `p_at` (bagian yang sudah dibebankan).
-- `p_versions`: jsonb array {seq, coverageStart, coverageEnd, amount, effectiveFrom}.
CREATE FUNCTION prepaid_amortized_calc(p_entry date, p_start date, p_versions jsonb, p_at date) RETURNS bigint AS $$
DECLARE
  cut date := CASE WHEN p_start IS NULL THEN NULL ELSE p_start - 1 END;
  v_seq int[]; v_from date[]; v_cs date[]; v_ce date[]; v_amt numeric[];
  tl int[] := '{}';       -- indeks versi pada garis waktu
  tl_from date[] := '{}';
  n int; i int; d date; best int; ti int;
  base numeric; deferred numeric; nxt date; fin date;
  sw date; seg date; day date; amt numeric; e date; last boolean; delta numeric;
  initial boolean; p int;
BEGIN
  IF p_at <= p_entry THEN RETURN 0; END IF;
  SELECT array_agg((x->>'seq')::int ORDER BY (x->>'seq')::int),
         array_agg(CASE WHEN (x->>'seq')::int = (SELECT min((y->>'seq')::int) FROM jsonb_array_elements(p_versions) y)
                          OR (x->>'effectiveFrom')::date < p_entry THEN p_entry ELSE (x->>'effectiveFrom')::date END ORDER BY (x->>'seq')::int),
         array_agg((x->>'coverageStart')::date ORDER BY (x->>'seq')::int),
         array_agg((x->>'coverageEnd')::date ORDER BY (x->>'seq')::int),
         array_agg((x->>'amount')::numeric ORDER BY (x->>'seq')::int)
    INTO v_seq, v_from, v_cs, v_ce, v_amt
    FROM jsonb_array_elements(p_versions) x;
  n := COALESCE(array_length(v_seq, 1), 0);
  IF n = 0 THEN RETURN 0; END IF;
  -- garis waktu: tanggal-tanggal berlaku (< p_at) terurut; versi aktif = seq terbesar yang from ≤ tanggal; catat bila berubah
  FOR d IN SELECT DISTINCT f FROM unnest(v_from) f WHERE f < p_at ORDER BY f LOOP
    best := NULL;
    FOR i IN 1..n LOOP
      IF v_from[i] <= d AND (best IS NULL OR v_seq[i] > v_seq[best]) THEN best := i; END IF;
    END LOOP;
    IF array_length(tl, 1) IS NULL OR tl[array_length(tl, 1)] <> best THEN
      tl := tl || best; tl_from := tl_from || d;
    END IF;
  END LOOP;
  IF array_length(tl, 1) IS NULL THEN RETURN 0; END IF;

  base := v_amt[tl[1]]; deferred := base;
  ti := 1;
  LOOP
    -- start(versi tl[ti], pada tl_from[ti], initial = ti = 1)
    IF ti <= array_length(tl, 1) AND (ti = 1 OR tl_from[ti] = day) THEN
      p := tl[ti]; initial := ti = 1;
      IF ti > 1 THEN
        delta := v_amt[p] - base; base := v_amt[p];
        deferred := GREATEST(deferred + delta, 0);
      END IF;
      d := CASE WHEN initial THEN p_entry ELSE day END;
      nxt := NULL; fin := NULL;
      IF v_cs[p] > v_ce[p] OR v_ce[p] < d OR (initial AND v_ce[p] = d) THEN
        deferred := 0;                                   -- manfaat sudah berakhir: dibebankan seluruhnya
      ELSE
        fin := v_ce[p];
        IF initial AND v_cs[p] <= d THEN                 -- catch-up pada tanggal entri
          nxt := d + 1;
          deferred := deferred - floor(deferred * (d - v_cs[p] + 1) / (v_ce[p] - v_cs[p] + 1));
        ELSE
          nxt := GREATEST(v_cs[p], d);
        END IF;
      END IF;
      ti := ti + 1;
    END IF;
    -- kejadian berikutnya: perubahan versi atau akhir segmen
    sw := CASE WHEN ti <= array_length(tl, 1) THEN tl_from[ti] ELSE NULL END;
    seg := NULL;
    IF nxt IS NOT NULL AND fin IS NOT NULL THEN
      e := (date_trunc('month', nxt) + interval '1 month - 1 day')::date;
      IF fin < e THEN e := fin; END IF;
      IF cut IS NOT NULL AND cut >= nxt AND cut < e THEN e := cut; END IF;
      seg := e;
    END IF;
    day := LEAST(sw, seg);
    EXIT WHEN day IS NULL OR day >= p_at;
    IF sw IS NOT NULL AND sw = day THEN
      CONTINUE;                                          -- perubahan versi diproses di awal putaran (menggantikan segmen yang berakhir hari itu)
    END IF;
    last := day = fin;
    IF last OR deferred <= 0 THEN amt := deferred;
    ELSE amt := floor(deferred * (day - nxt + 1) / (fin - nxt + 1));
    END IF;
    deferred := deferred - amt;
    IF last THEN nxt := NULL; fin := NULL; ELSE nxt := day + 1; END IF;
  END LOOP;
  RETURN (base - deferred)::bigint;
END;
$$ LANGUAGE plpgsql IMMUTABLE;

-- Pembungkus dari tabel: versi jadwal yang SUDAH tersimpan untuk entri itu (dipanggil BEFORE INSERT → versi baru belum termasuk).
CREATE FUNCTION prepaid_amortized_before(p_entry uuid, p_at date) RETURNS bigint AS $$
  SELECT prepaid_amortized_calc(e."entryDate", cs."accrualStartDate",
           COALESCE((SELECT jsonb_agg(jsonb_build_object('seq', p."seq", 'coverageStart', p."coverageStart", 'coverageEnd', p."coverageEnd",
                                                         'amount', p."amount", 'effectiveFrom', p."effectiveFrom") ORDER BY p."seq")
                       FROM "prepaid_schedules" p WHERE p."cashEntryId" = p_entry), '[]'::jsonb),
           p_at)
    FROM "cash_entries" e CROSS JOIN "company_settings" cs
   WHERE e."id" = p_entry AND cs."id" = 1
$$ LANGUAGE sql STABLE;

CREATE FUNCTION trg_prepaid_schedules_amortized_check() RETURNS trigger AS $$
DECLARE done bigint;
BEGIN
  IF NEW."seq" > 1 THEN
    done := COALESCE(prepaid_amortized_before(NEW."cashEntryId", NEW."effectiveFrom"), 0);
    IF NEW."amount" < done THEN
      RAISE EXCEPTION 'Jadwal prabayar: nominal baru (%) lebih kecil daripada bagian yang sudah dibebankan sebelum % (%)', NEW."amount", NEW."effectiveFrom", done
        USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
-- Setelah prepaid_schedules_insert_check (yang mengunci baris entri FOR UPDATE): urutan nama trigger.
CREATE TRIGGER "prepaid_schedules_zz_amortized_check" BEFORE INSERT ON "prepaid_schedules"
  FOR EACH ROW EXECUTE FUNCTION trg_prepaid_schedules_amortized_check();

-- ───────────────────────────── 2. Kapasitas tautan bayar tagihan per tanggal (sama dengan `linkCapacity` service) ─────────────────────────────
-- Σ tautan yang BERLAKU pada setiap tanggal ≥ tanggal entri baru ≤ total tagihan. Berlaku = entri menunggu/disetujui bertanggal ≤ t dan belum dibalik
-- pada/sebelum t — termasuk tautan yang entrinya dibalik kemudian, pada rentang [tanggal entri, tanggal pembalikan).
CREATE FUNCTION trg_vendor_bill_payments_capacity() RETURNS trigger AS $$
DECLARE bill_total bigint; new_date date; worst RECORD;
BEGIN
  SELECT "total" INTO bill_total FROM "vendor_bills" WHERE "id" = NEW."billId";
  SELECT "entryDate" INTO new_date FROM "cash_entries" WHERE "id" = NEW."cashEntryId";
  IF bill_total IS NULL OR new_date IS NULL THEN RETURN NEW; END IF; -- ditolak trigger insert_check
  WITH links AS (
    SELECT p."amount"::numeric AS amount, e."entryDate" AS d,
           (SELECT MIN(x."entryDate") FROM "cash_entries" x WHERE x."reversesEntryId" = e."id") AS r
      FROM "vendor_bill_payments" p JOIN "cash_entries" e ON e."id" = p."cashEntryId"
     WHERE p."billId" = NEW."billId" AND e."status" IN ('PENDING', 'APPROVED')
    UNION ALL
    SELECT NEW."amount"::numeric, new_date, NULL::date
  ), cps AS (SELECT DISTINCT l.d AS t FROM links l WHERE l.d >= new_date)
  SELECT c.t, (SELECT SUM(l.amount) FROM links l WHERE l.d <= c.t AND (l.r IS NULL OR l.r > c.t)) AS active
    INTO worst
    FROM cps c ORDER BY 2 DESC, 1 LIMIT 1;
  IF worst.active > bill_total THEN
    RAISE EXCEPTION 'Tautan pembayaran tagihan: Σ pembayaran tertaut pada % menjadi % (melebihi total tagihan %)', worst.t, worst.active, bill_total
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
-- Setelah vendor_bill_payments_insert_check (mengunci tagihan & entri FOR UPDATE) dan vendor_bill_payments_zz_prepaid_check.
CREATE TRIGGER "vendor_bill_payments_zzz_capacity" BEFORE INSERT ON "vendor_bill_payments"
  FOR EACH ROW EXECUTE FUNCTION trg_vendor_bill_payments_capacity();
