# WoT Replay 2D — Mūšio analizatorius

100 % naršyklėje veikiantis **World of Tanks (`.wotreplay`)** mūšių 2D minižemėlapio atkūrimo ir taktinės analizės įrankis (be jokio serverio — failai iššifruojami lokaliai naršyklėje).

## Galimybės

- **Pilnas `.wotreplay` iššifravimas naršyklėje**: Blowfish ECB + Wargaming XOR blokų grandinė, natyvus `DecompressionStream` (`zlib`), BigWorld paketų (`0x0A`, `0x1C`, `0x08`, `0x21`, `0x23`) ir Python Pickle v2 dekodavimas (suderinta ir ištestuota su **WoT 2.4.2.0**).
- **Interaktyvus 2D minižemėlapis**:
  - Automatiniai HD minižemėlapiai + taktinis `A1–K0` tinklelis (offline režimui) + nuosavo žemėlapio PNG įkėlimas.
  - Sklandus atkūrimas (`0.5×–16×`), priartinimas (`1.0×–4.0×`) ir tempimas pele.
  - Autentiškos WoT tankų klasių ikonos (LT, MT, HT, PT-SAU, SPG), korpuso kryptis, šūvių traseriai, žalos skaičiai ir išmanios nepersidengiančios etiketės.
- **Taktiniai analizės sluoksniai**:
  - Judėjimo pėdsakai (*30 s / Pasirinktas / Visas mūšis*).
  - Tikslaus mastelio matomumo ir šaudymo apskritimai (`50 m`, tanko matymo nuotolis, `445 m`, `564 m`).
  - Terminiai šilumos žemėlapiai (*Pozicijų tankis / Sunaikinimo vietos / Kovos židiniai*) su komandų filtrais.
- **Analitikos skydelis (5 kortelės)**:
  - **✦ AI Coach (Hibridinis treneris)**: momentinis `1.0–10.0` mūšio reitingas pagal tanko klasę, **Tavo minusai** su paspaudžiamais `⏱` šuoliais į 2D žemėlapį, **Kas nepriklausė nuo tavęs** (tiksli artilerijos žala ir *stun*, neaptiktų priešų žala, komandos HP griūtis, `1v3+` fokusavimas) + pasirenkama gilioji AI analizė su **bet kurio tiekėjo API raktu** (Gemini, Claude, OpenAI, DeepSeek, OpenRouter, Groq, xAI — tiekėjas atpažįstamas automatiškai pagal rakto pradžią).
  - **HP & Gyvų tankų grafikai** (sinchronizuoti su atkūrimu — paspaudus peršoka laikas).
  - **Tanko inspektorius** (su individualiu HP eigos mini-grafiku).
  - **Įvykiai & Chat** (chronologinis nužudymų, pokalbių ir bazių užėmimo žurnalas su šuoliu `t - 3 s`).
  - **Rūšiuojama Pomūšio lentelė (*Scoreboard*)** + **Paketų diagnostika**.
- **Dvikalbė sąsaja (`LT ⇄ EN`)**, **Daltonikų režimas** ir įmontuoti **Demo mūšiai** (*Prokhorovka*, *Himmelsdorf*) bei tikras *Maus (Safe Haven)* pavyzdys.

## Paleidimas lokaliai

Kadangi projektas naudoja standartinius ES modulius be jokių išorinių priklausomybių (`npm install` nereikalingas), užtenka bet kurio statinio HTTP serverio:

```bash
cd /Users/edwinas/WOTanalizatorius
python3 -m http.server 8765
```

Tuomet naršyklėje atidarykite: `http://localhost:8765`

## Vienetiniai testai

```bash
node --test tests/parser.test.mjs
```

## Publikavimas per GitHub Pages

Kadangi aplikacija 100 % statinė, įkėlus (`git push`) į GitHub repozitoriją `WOTanalizatorius`, nustatymuose (**Settings → Pages → Deploy from a branch → `main` / `/ (root)`**) galite iškart įjungti viešą puslapį.
