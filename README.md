# Mutfak

Bütçeye göre haftalık sabah-akşam yemek planı, dolap ve son tüketim takibi, israfsız alışveriş listesi.

- **Uygulama:** https://sercanykb.github.io/mutfak/ (telefonda Safari > Paylaş > Ana Ekrana Ekle)
- **Fiyatlar:** `.github/workflows/prices.yml` her sabah 07:20'de `marketfiyati.org.tr`'den yakındaki şubelerin fiyatlarını çekip `data/prices.json`'a yazar. Elle çalıştırmak için: Actions > Fiyatları güncelle > Run workflow.
- **Konum:** `data/config.json` içindeki enlem/boylamı değiştir.
- **Tarifler:** `data/recipes.json` (kişi başı gram/adet). Uygulamadan kendi tarifini de ekleyebilirsin.
- **Veriler:** dolap, plan ve tercihler telefonun kendi hafızasında durur; Ayarlar > Yedek ile taşınır.
