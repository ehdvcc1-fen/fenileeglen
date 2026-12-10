# FenİleEğlen — çevrim içi sınıf platformu

Bu proje, öğretmen ve öğrencilerin farklı cihazlardan aynı sınıf oturumuna katılabildiği Node.js + Socket.IO + SQLite tabanlı bir başlangıç sürümüdür.

## Gereksinimler
- Node.js 20 veya üzeri
- Sunucu/hosting üzerinde kalıcı disk (SQLite veritabanı için)
- Üretimde HTTPS

## Yerel kurulum
1. Proje klasöründe terminal açın.
2. `npm install`
3. `.env.example` dosyasını `.env` adıyla kopyalayın.
4. `.env` içindeki `JWT_SECRET` değerini uzun, rastgele ve gizli bir değerle değiştirin.
5. `TEACHER_SETUP_KEY` sadece sunucu kurulumunda kullanılacak bir yönetici anahtarıdır; öğretmen hesabı komut satırından oluşturulur.
6. `npm run teacher:create -- --username=ogretmen --password='EnAz12Karakter!'`
7. `npm start`
8. Tarayıcıda `http://localhost:3000` adresini açın.

## Yayına alma notları
- HTTPS zorunlu olacak şekilde reverse proxy/hosting yapılandırın.
- `.env`, `data/` ve veritabanı dosyasını web kök dizinine koymayın.
- `JWT_SECRET` değerini her ortam için ayrı ve güçlü tutun.
- Kalıcı disk ve düzenli şifreli yedekleme kullanın.
- Alan adı, HTTPS, yedekleme, güncelleme ve erişim logları hosting sağlayıcısında yapılandırılmalıdır.
- Bir okulda gerçek öğrencilerle kullanmadan önce okul yönetimi/veli bilgilendirmesi, veri saklama süresi, erişim yetkileri ve KVKK süreçleri yetkili yetişkin/kurum tarafından gözden geçirilmelidir.
- Öğrencilerden soyadı, telefon, e-posta, doğum tarihi veya gereksiz kişisel veri istemeyin. Takma ad kullanın.
- Bu paket üretime geçiş için başlangıç kodudur; canlıya almadan önce güvenlik testi, yük testi, erişilebilirlik testi ve öğretmen akışlarının uçtan uca kabul testi yapılmalıdır.

## Gerçek zamanlı akış
- Öğretmen giriş yapar ve sınıf oluşturur.
- Sunucu 6 haneli benzersiz sınıf kodu üretir.
- Öğrenci kod + takma ad ile katılır.
- Socket.IO, sınıf katılımcı listesini öğretmen ekranına iletir.
- Öğretmenin başlattığı etkinlik sınıf odasına yayınlanabilir.
- Öğrenci oyun sonucu API üzerinden sunucuya kaydedilir.

## Mevcut oyunlar
13 oyun kartı ve etkileşimli mini oyun akışları bulunur. Bu sürümde oyunlar eğitim amaçlı prototip seviyesindedir; içerik doğruluğu ve müfredat eşleştirmesi alan öğretmenleri tarafından son kez gözden geçirilmelidir.

## Ödev, alıştırma ve duyuru özellikleri
- Öğretmen her sınıfa ayrı ödev, alıştırma veya duyuru yayınlayabilir.
- Ödev/alıştırma başlığı, açıklaması ve en fazla 10 açık uçlu soru eklenebilir.
- İsteğe bağlı son teslim tarihi belirlenebilir.
- İsteğe bağlı süre (1–480 dakika) belirlenebilir. Geri sayım öğrenci **Çalışmaya başla** düğmesine bastığında başlar; ayrıca son teslim tarihi de kontrol edilir.
- Öğrenci yanıtlarını gönderir; teslim bilgisi veritabanına kaydedilir.
- Öğretmen öğrenci yanıtlarını görüntüler, 0–100 arası not ve geri bildirim ekleyebilir.
- Duyurular sınıf panosunda görünür; yeni duyuru/ödev yayınlandığında açık öğrenci ekranına bildirim gönderilir.

Bu özellikler başlangıç uygulamasıdır. Gerçek okul kullanımından önce farklı cihazlarda uçtan uca test, yetkili yetişkin/okul onayı, KVKK incelemesi, yedekleme ve güvenlik denetimi yapılmalıdır. Bu sürümde ödev yanıtları açık uçlu metindir; otomatik çoktan seçmeli puanlama veya dosya/fotoğraf yükleme bulunmaz.
