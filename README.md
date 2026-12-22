# Canlı Likidasyonlar

Hyperliquid borsasındaki 7 varlıkta zorla kapatılan (likide edilen) pozisyonları canlı gösteren, telefona uygun site.

**Varlıklar:** WTI Petrol, Gümüş, Altın, Brent Petrol, Apple, Tesla, EUR/USD (`xyz:CL`, `xyz:SILVER`, `xyz:GOLD`, `xyz:BRENTOIL`, `xyz:AAPL`, `xyz:TSLA`, `xyz:EUR`)

> Veriler Hyperliquid borsasından gelir ve **Pocket Option OTC fiyatlarını yansıtmayabilir**. Site AL/SAT sinyali vermez; yatırım tavsiyesi değildir. Hyperliquid veya Pocket Option ile bağlantısı yoktur.

## Ne gösterir?

- Long mu short mu likide oldu, hangi fiyattan, kaç dolar, ne zaman
- 3, 15, 30 saniye; 1, 3, 5, 30 dakika; 1, 2 saatlik pencereler, kapanışa geri sayım
- Her dakikanın son 2 saniyesinde büyük toplam
- Mum grafiği üzerinde likidasyonlar, canlı akış, bekleyen likidasyon haritası
- Saat dilimi: UTC+1 (varsayılan), UTC−5, UTC+0, UTC+3, UTC+5:30, UTC+8 (yaz saati uygulanmaz)
- Telefon ve bilgisayar/tablet görünümü, Türkçe ve İngilizce

## Nasıl çalışır?

Sunucu yoktur. Sayfa, borsanın herkese açık ve ücretsiz resmî adresine (`api.hyperliquid.xyz`) doğrudan bağlanır. Anahtar veya hesap gerekmez; başka hiçbir yere veri gönderilmez.

- Bir işlem ancak borsanın cüzdan kayıtlarındaki **resmî likidasyon işareti** varsa likidasyon sayılır. Tahmin yoktur.
- Her işlem borsa zamanı ve numarasıyla tanınır; aynı işlem iki kez sayılmaz.
- Her dakika için sayfanın gördüğü işlem sayısı, borsanın kendi mumundaki işlem sayısıyla karşılaştırılır. Eşit değilse o pencere "eksik veri" diye işaretlenir.
- "Bu pencerede likidasyon yok" yalnızca kanıtlandığında, "Veri alınamıyor" yalnızca bağlantı koptuğunda yazar.

## Sınırları

- Yalnızca sayfa açıkken veri toplar. Kayıtlar bu cihazda 24 saat saklanır. Sayfa kapalıyken geçen sürenin tamamı geri getirilemez; o pencereler işaretlenir.
- Bekleyen likidasyon haritası yalnızca bilinen cüzdanları kapsar; kapsanan oran haritada yazar.
- Borsa, internet adresi başına sorgu sayısını sınırlar. Aynı anda tek sekmede kullanın.

## Geliştirme

```
npm install
npm test             # birim testleri
npm run build        # dist/ klasörünü üretir
node test/e2e.mjs live   # tarayıcı testi (Playwright gerekir): live, outage, lost, tabs, layout, burst, clock
```

Depo kökündeki `index.html`, `app.js`, `style.css`, `manifest.webmanifest` ve `icon-*.png` derlenmiş sitedir; kaynak kod `src/` klasöründedir.

Grafik: [TradingView Lightweight Charts™](https://www.tradingview.com/) (Apache 2.0). Diğer lisanslar: `LICENSES.txt`.

---

*English:* live liquidations for 7 Hyperliquid markets, straight from the exchange's free public API to your browser; no server, no keys. A trade counts as a liquidation only when the exchange flags it. Anything not proven complete is marked. Prices may not reflect Pocket Option OTC prices. No trading signals.
