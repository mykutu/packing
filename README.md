# 3B Paketleme — Konteyner Yerleşim Optimizasyonu

Sürüm: **2026.09.06.01**

Kutu, silindir veya boru konteyner içine kutu, silindir, küre, koni ve boru parçalar yerleştirir. Türkçe arayüz, bağımlılıksız Canvas 3B görünümü, parça başına dönüş ve kütle ayarı, JSON içe/dışa aktarımı içerir. Ölçüler **mm**, kütleler **kg/adet** cinsindendir.

## Başlatma

GitHub üzerinden **Code → Download ZIP** ile indirip arşivi açın veya depoyu klonlayın:

```sh
git clone https://github.com/mykutu/packing.git
cd packing
```

Mac'te `Baslat.command` dosyasına çift tıklayın. Node.js varsa yerel sunucu ve tarayıcı açılır. Terminalden:

```sh
node serve.mjs --open
```

Adres: http://127.0.0.1:8091. Sunucu yalnızca bu bilgisayardan erişilir; yalnızca uygulama dosyalarını sunar.

Sunucu olmadan `index.html` de modern bir tarayıcıda açılabilir. **`packing-core.js` aynı klasörde kalmalıdır.** İnternet veya paket kurulumu gerekmez. Kayıtlar tarayıcı ve adres bazındadır: `localhost`, `127.0.0.1` ve doğrudan dosya açılışı farklı kayıt alanları kullanabilir. Taşımak için JSON dışa/içe aktarımını kullanın.

## Yeni yerleşim hedefi

Varsayılan hedef **En az kullanılan hacim (Z)**:

1. Önce yerleşen parça sayısını en yüksek tutar.
2. Eşit sayıda parça için konteyner tabanından en üst gerçek parça noktasına kadar kullanılan hacmi küçültür.
3. Eşitlikte ağırlık merkezini aşağı çeker; ardından yerleşen gerçek parça hacmini tercih eder.

Kullanılan hacim = konteynerin kullanılabilir kesit alanı × yığın yüksekliği. Kutu için X×Y; silindir için daire; boru için halka kesiti kullanılır. **Boy yönü burada Z kabul edilir.** Bu değer parçaların kendi hacimleri toplamından farklıdır; tabandan yığının tepesine kadar aradaki boşlukları da kapsar.

Diğer hedefler: gerçek parça hacmini artırma, parça sayısını artırma ve ağırlık merkezini düşürme. Öncelikler ayrı ayrı karşılaştırılır; büyük hacimlerin parça sayısı önceliğini bozabileceği sabit çarpanlı puanlama kaldırılmıştır.

## Geometri güvenliği

- Parça maskelerinin boyutları **yukarı yuvarlanır**. Parçanın tamamı ızgara içinde temsil edilir.
- Hücre merkezine bakmak yerine hücrenin tamamıyla şeklin olası kesişimi hesaplanır. Dönmüş hücreler yerel koordinatlarda kapsayan aralıklarla değerlendirilir. Bu yaklaşım gerektiğinde fazla hücre ayırır, gerçek katıyı eksik temsil etmez.
- Konteyner hücreleri ancak **tamamı konteyner içindeyse** kullanılabilir. Dış silindir duvarında en uzak nokta, borunun iç boşluğunda en yakın nokta kontrol edilir.
- Ayrılmış parça hücreleri ortak kullanılamaz. Böylece gerçek katıların birbirine girmesi ve konteyner dışına taşması engellenir; yüzeylerin temas etmesine izin verilir.
- Boşluk seçeneği, parça çevresinde bir ek hücre katmanı ayırır: parçalar arasında en az seçilen hücre boyutu kadar açıklık bırakır. Duvar kenarında ayrıca aynı açıklığı zorunlu tutmaz.

**Karşılığı:** Kaba çözünürlükte gerçekte sığabilecek bazı parçalar yerleşmeyebilir. Daha küçük hücre, daha az geometri kaybı ve daha fazla hesap demektir. Eğik ve eğri şekillerde bu temkinli yaklaşım özellikle belirgindir. “Yerleşmeyen” ifadesi matematiksel olarak sığmasının imkânsız olduğunu kanıtlamaz.

## Arama ve performans

Her parça için bütün mevcut yönelimlerin ilk uygun konumu aranır. Adaylar oluşacak yığın tepesi, parçanın kendi tepesi ve köşe konumuna göre karşılaştırılır. Böylece ilk boş noktada gereksiz yere yüksek bir yönelim seçilmez.

Arama hacim, sınır kutusu, yükseklik ve liste sıralamalarıyla başlar; rastgele sıralamalar, takas, taşıma ve blok ters çevirme ile sürer. Azalan olasılıkla farklı sıralamalar araştırılır. Bulunan en iyi çözüm daima korunur. Serbest dönüş, eksen hizalı yönelimleri de içerir.

- Hesaplama ayrı bir **Web Worker** içinde çalışır. Görünüm ana sayfada yanıt vermeye devam eder.
- **Durdur**, worker'ı sonlandırır ve varsa o ana kadar iletilmiş en iyi çözümü gösterir.
- Girdi değişince devam eden arama iptal edilir ve eski sonuç temizlenir.
- Geometri maskeleri arama boyunca tekrar kullanılır. Çakışma elemesinde 3B ön-toplam ve dolu çekirdek kullanılır. Tam dolu maskelerde çekirdek doğrudan bulunur; diğer şekillerde sınırlı sayıda örnek kullanılarak gereksiz bellek tüketimi önlenir.
- Üst sınırlar: 4 milyon konteyner hücresi, tek maskede 4 milyon hücre, önbellekte 16 milyon maske hücresi, 200 parça türü ve toplam 2000 adet. Sınırlar aşılırsa açıklayıcı hata gösterilir.
- 3/10/30 saniye arama bütçesi bulunur. Bütçe hücre katmanlarında ve konum taramasında kontrol edilir; son atomik hesap ve sonuç aktarımı küçük bir ek süre alabilir. Süre sonunda kısmi ama geçerli bir çözüm dönebilir.

Küresel optimum garantisi yoktur. Serbest dönüş sürekli açı optimizasyonu değil, örneklenmiş açılardır. Sabit rastgele tohum kullanılır; süre bütçesinde donanım hızı deneme sayısını ve son sonucu değiştirebilir. Yerçekimi, temas desteği, yük taşıma dayanımı ve yükleme sırası modellenmez.

## Kütle ve ağırlık merkezi

Parça tablosundaki **kg/adet** alanı isteğe bağlıdır. Boş bırakılan parçalarda 1 kg/L yoğunluk varsayılır; sonuç ekranı bunu belirtir. Koni için homojen katının merkezi tabandan yüksekliğin dörtte biri olarak alınır ve dönüşle birlikte taşınır. Yığın tepesi de döndürülmüş sınır kutusundan değil şeklin gerçek düşey uzanımından hesaplanır.

## Kayıt ve doğrulama

JSON yüklenirken şekiller, ölçüler, boru çapları, adetler, kütleler, renkler ve algoritma ayarları doğrulanır. Dosya en fazla 1 MB olabilir. Geçersiz veri mevcut projenin yerine kaydedilmez. Eski dönüş/süre alanları dönüştürülür. Kullanıcı metinleri sonuç mesajlarında HTML olarak çalıştırılmaz. Tarayıcıya kayıt başarısız olursa bildirilir.

## Dosyalar ve doğrulama

| Dosya | Görev |
|---|---|
| `index.html` | Arayüz, kayıtlar, 3B çizim ve worker yaşam döngüsü |
| `packing-core.js` | Ortak saf geometri, doğrulama ve arama motoru |
| `serve.mjs` | Yerel önizleme sunucusu |
| `Baslat.command` | Mac başlatıcısı |
| `tests/packing.test.cjs` | Geometri, hedefler, veri doğrulama ve worker testleri |
| `tests/server.test.mjs` | Sunucu erişimi ve bozuk istek testleri |

Node.js ile ek bağımlılık olmadan:

```sh
node --test tests/*
```

18 otomatik test; 10,4 mm taşma regresyonu, bağımsız ayırıcı eksen yöntemiyle döndürülmüş kutu çakışmaları, beş şeklin örneklenen katı noktalarının maske kapsamı, eğri konteyner ve boru iç duvarı, ince boru, boşluk, kütle merkezi, hedef öncelikleri ve worker aktarımını kapsar. Tarayıcıda tamamlanan arama, Durdur, girdi değişiminde iptal ve konsol hataları ayrıca kontrol edilmiştir.
