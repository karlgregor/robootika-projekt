# Tehisintellektil põhinev koduassistent

IFI6203.DT robootikaprojekt: Node.js-i server töötleb telefoni hääl- ja
tekstipäringuid ning Heltec WiFi Kit 32 V3 edastab käsud Arduino UNO R4 WiFi-le.
Heltec kuvab vastused OLED-ekraanil ja toetab ka tekstisisendit USB kaudu.
UNO juhib sisseehitatud LED-i, seadistatavaid digitaalväljundeid ning mõõdab
DHT22 abil temperatuuri ja õhuniiskust. Server toetab eesti ja inglise keelt;
Groq tuvastab kõne ning teksti tõlgendamiseks saab valida eraldi AI-teenuse.

## Käivitamine

1. Seadista [server](src/server/README.md), autentimine ja seadme HTTPS-ühendus.
2. Ühenda plaadid [UART-ühenduse juhendi](src/firmware/serial-link/README.md#wiring) järgi ning laadi UNO-le `UnoSerialTest`.
3. Seadista Wi-Fi ja serveri aadress ning laadi Heltecile [HeltecApiTest](src/firmware/heltec-api/README.md).
4. Ava Helteci Serial Monitor: **115200 baud**, **Newline**. Saada näiteks
   `Pane tuli põlema` või `Mis on toas temperatuur ja õhuniiskus?`.
5. Telefoni kasutamiseks ava serveri avalik HTTPS-aadress, logi sisse ning
   esita teksti- või häälepäring.

UART töötab kiirusel **9600 baud**. Kasuta plaatide vahel 3,3 V / 5 V
loogikataseme muundurit ja ühist maad. DHT22 andmeliin ühendub UNO D2-ga.
Täpne juhtmestik ja teekide versioonid on püsivara juhendites.

## Projekti struktuur

- `src/firmware/heltec-api/` – Helteci võrguühendus, OLED ja UNO juhtimine.
- `src/firmware/serial-link/` – UNO LED-i ja DHT22 kontroller ning Helteci UART-diagnostika.
- `src/server/` – teksti- ja helipäringute töötlemine, brauseritest, seadistuspaneel ja testid.
- `src/hardware/` – kasutatava riistvara loetelu.
- `docs/` – projekti dokumentatsioon ja edasised plaanid.

Arduino IDE ja PlatformIO kasutavad samu `.ino` faile.

## Praegune võimekus

Telefoni päringud jõuavad serveri kaudu Heltecile ja UNO-le. Server jälgib käsu
täitmist ning UNO kinnitab väljundi seadistamise. Heltec avaldab värskeid DHT22
näite ja kuvab ka üldiste küsimuste vastused OLED-il. Puuduvat või aegunud
mõõtmist ei kasutata.

Kohalikus juhtpaneelis saab seadistada UNO D3–D12 sisse- ja väljalülitatavaid
väljundeid, kirjeldusi ning fraasi- ja tähendusreegleid. Server toetab ilmapäringuid,
valikulist Qwen kõnetuvastuse varuteenust ja ElevenLabs häälvastuseid telefonis.
Helteci mikrofon ja kõlar, servo liikumine ning eraldi ventilaatori-, kardina- ja
unerežiimikäsud on veel teostamata.

## Kontrollid

```sh
cd src/server
npm ci
npm test
npm run typecheck
npm run build
```

Püsivara kontrollimiseks käivita projekti juurkataloogist:

```sh
pio run -d src/firmware/heltec-api
pio run -d src/firmware/serial-link
```

Loo kohalikud `.env` ja `secrets.h` näidisfailide põhjal ning käivita serveri
seadistusskriptid. Need loovad seadme tokeni `DeviceAuth.h` ja kohaliku HTTPS-i
jaoks `DeviceTrust.h`. Kohalikud seaded, võtmed ja genereeritud failid on Gitist
välja jäetud. Telefon kasutab sisselogimisseanssi ja Heltec eraldi tokenit;
püsivara kontrollib HTTPS-sertifikaati. Praeguses seadistuses kasutab telefon
ngroki HTTPS-aadressi ja Heltec serveri eraldi kohalikku HTTPS-aadressi.

## Meeskond

Karl-Gregor Keerles, Taaniel Tubin, Raimond Lige, Karel Reose, Patrick Jurs.
IFI6203.DT Robootika, 2026 sügis.
