# Kopie cyfrowe (NFT) w SC22

Wdrożenie przewodnika „Platforma muzyczna NFT – przewodnik budowy krok po kroku” w istniejącym
stacku SC22 (Vite + React, Node `server.js`, MongoDB, Vercel). Zamiast przepisywać aplikację na
Next.js/Postgres, warstwa NFT jest dołożona jako osobny moduł.

## Jak to działa

- Artysta klika **Sell copies** przy swoim utworze: cena w zł (i w ETH w trybie on-chain), nakład
  (0 = bez limitu), tantiemy z odsprzedaży (maks. 10%). Każde wydanie to jeden token ERC-1155.
- Fan widzi chip **Buy copy · 19 zł · 12/50 sold**. Bez kopii słyszy **30-sekundowy podgląd**
  (serwer ucina strumień), z kopią dostaje podpisany link do pełnego utworu ważny 10 minut.
- Zakup: kartą (Stripe Checkout → webhook → mint), krypto (fan sam wywołuje `buy()` i backend
  weryfikuje transakcję) albo w trybie testowym za darmo. Przy kasie wymagana zgoda na
  natychmiastowy dostęp i utratę 14-dniowego prawa odstąpienia.
- Strona konta → **Copies & wallet**: podpięcie portfela (podpis wiadomości), moje kopie,
  studio artysty (sprzedaż, zarobek 90%, pauza sprzedaży, wypłata `withdraw()`).
- Utworu, z którego sprzedano kopie, nie da się usunąć.

## Tryby

| Tryb | Kiedy | Własność kopii |
|------|-------|----------------|
| `ledger` | brak `NFT_*` w `.env` | kolekcja `nft_holdings` w MongoDB (do testów i przed deployem kontraktu) |
| `chain` | ustawione `NFT_RPC_URL`, `NFT_CONTRACT_ADDRESS`, `NFT_BACKEND_PRIVATE_KEY` | `balanceOf` w kontrakcie; odsprzedaż przenosi dostęp |

## Pliki

- `contracts/` – Foundry: `src/MusicEditions.sol` (ERC-1155 + ERC-2981 + role + pull payment),
  `test/MusicEditions.t.sol`, `script/Deploy.s.sol`.
- `shared/musicEditionsAbi.js` – ABI używane przez backend i frontend.
- `lib/nft.js` – całe API: `/api/nft/*`, `/api/webhooks/stripe`, gating `/api/audio/:id`.
- `src/nft.jsx` – UI: zakup, wystawianie, podgląd w odtwarzaczu, panel konta.

## Portfele: tylko Privy

Jedyny rodzaj portfela to [Privy](https://privy.io) (konfiguracja: „Privy wallets” na końcu). Serwer nie tworzy
i nie przechowuje kluczy – zna tylko adres, potwierdzony podpisem. Portfel powstaje przyciskiem portfela na górze
albo automatycznie przy pierwszym zakupie, sprzedaży lub dodaniu utworu.

- Zakup za ETH, transfer, wystawienie i wypłatę podpisuje użytkownik w Privy. Wycofanie oferty robi serwer.
- Stare portfele w aplikacji: nowe nie powstają. Po założeniu Privy ich zawartość (kopie, przychody, ETH) jest
  przenoszona; „Move to Privy” można powtarzać. Utwory wydane wcześniej na blockchainie zawsze płacą na stary
  adres, dlatego zaszyfrowane klucze i `WALLET_ENCRYPTION_KEY` trzeba zachować.

## Podłączenie do blockchaina (Base Sepolia, testnet)

Bez Foundry, samym Node:

1. Utwórz dwa portfele – deployer (płaci za wdrożenie, zostaje adminem) i serwer (wystawia i mintuje):
   ```bash
   npm run wallet:new -- deployer
   npm run wallet:new -- server
   ```
2. Zdobądź darmowe testowe ETH na Base Sepolia dla obu adresów (faucet, np. Coinbase Developer
   Platform lub Alchemy). Deployer potrzebuje ok. 0.01 ETH, serwer trochę na gaz za mintowanie.
3. `cp contracts/.env.example contracts/.env` i wpisz: `DEPLOYER_KEY` (klucz deployera),
   `BACKEND_SIGNER` (adres serwera), opcjonalnie `TREASURY` (adres na prowizję 10%).
4. Wdróż kontrakt:
   ```bash
   npm run contract:deploy
   ```
5. Skrypt wypisze `NFT_CHAIN`, `NFT_RPC_URL`, `NFT_CONTRACT_ADDRESS` – dopisz je do głównego `.env`
   razem z `NFT_BACKEND_PRIVATE_KEY` (klucz portfela serwera) i `AUTH_SECRET`, potem zrestartuj serwer.
   `/api/nft/config` pokaże `"mode": "chain"`.

Od tego momentu każda nowa kopia jest tokenem w kontrakcie (widać ją na sepolia.basescan.org).
Kopie z trybu testowego (MongoDB) nie przechodzą na blockchain – to osobny tryb.

Alternatywnie Foundry:

```bash
curl -L https://foundry.paradigm.xyz | bash && foundryup
cd contracts
forge install OpenZeppelin/openzeppelin-contracts foundry-rs/forge-std --no-commit
forge test -vv
source .env && forge script script/Deploy.s.sol --rpc-url $BASE_SEPOLIA_RPC \
  --private-key $DEPLOYER_KEY --broadcast --verify --etherscan-api-key $BASESCAN_KEY
```

Stripe: `STRIPE_SECRET_KEY` + webhook `checkout.session.completed` na `/api/webhooks/stripe`
(`stripe listen --forward-to localhost:3003/api/webhooks/stripe`).

## Czego z przewodnika jeszcze nie ma

- HLS z AES-128 i kluczami z KMS – teraz podgląd to ucięty strumień, a pełny plik idzie przez
  krótko ważny podpisany link (prostsze, słabsze przeciw zgrywaniu).
- IPFS/Pinata dla metadanych i okładek – metadane serwuje `/api/nft/metadata/{id}`.
- Albumy (model danych je obsługuje: `songIds[]`), indexer zdarzeń, rate limiting, kolejka mintów
  (nieudany mint zostaje w `paid` i jest ponawiany przy wejściu na stronę konta).
- Logowanie: dodane podpisane tokeny tylko dla endpointów NFT i streamu; pozostałe stare
  endpointy nadal ufają e-mailowi z requestu.
- Audyt kontraktu, multisig admina, opinia prawna (MiCA, ZAiKS, VAT OSS) – krok 10–12.


## Workflow z dokumentu „Jak działa platforma muzyczna NFT”

| Krok | Gdzie w aplikacji |
|---|---|
| Rejestracja + portfel | portfel Privy, zakładany przy pierwszym użyciu |
| Artist Studio, album | Account → „Release an album”: tytuł, opis, tracklista, cena, liczba kopii, royalty, akceptacja regulaminu i licencji |
| Marketplace | zakładka **Market** → „New releases” (okładka, artysta, tracklista, cena, ile zostało) |
| Strona albumu | tracklista z podglądem, oferty odsprzedaży, historia własności |
| Zakup | karta (Stripe), ETH z portfela Privy, tryb testowy |
| My Collection | Home → „My collection”: Details / Transfer / Sell, „On sale (in escrow)” z wycofaniem |
| Transfer | tylko do kont SC22 (nazwa, e-mail, adres portfela). Kontrakt blokuje transfer na niezarejestrowane portfele (`registered`, `REGISTRAR_ROLE`) |
| Odsprzedaż | `list()` blokuje kopię w escrow kontraktu, czas trwania 1–90 dni; `buyListing()` dzieli: sprzedający 92,5%, artysta 5% (royalty), platforma 2,5%; karta → `settleListing()` i zapis należności w `nft_payouts` |
| Historia | `nft_events` (published, mint, transfer, listed, cancelled, expired, sale) z hashami transakcji |

Opłaty sieci za transfer/wystawienie płaci użytkownik albo Privy (`PRIVY_SPONSOR_GAS`). Wycofanie oferty wykonuje serwer (MINTER może
zwrócić kopię z escrow), więc też nie kosztuje użytkownika.

Kontrakt się zmienił – trzeba go wdrożyć ponownie (`npm run contract:deploy`, nadaje też REGISTRAR_ROLE).

Nie zrobione z dokumentu: ERC-721 (unikalne egzemplarze z numerami – teraz wszystko to ERC-1155,
1/1 = edycja o rozmiarze 1), płatności USDC, logowanie Google/Privy, IPFS, FastAPI + PostgreSQL
(zostaje Node + MongoDB), automatyczne wypłaty kartowe dla sprzedających (Stripe Connect).

## Każdy utwór to NFT

Formularz „Add song” wymaga ceny (zł), liczby kopii, tantiem od odsprzedaży (domyślnie 5%) i potwierdzenia praw. Serwer publikuje utwór od razu jako wydanie NFT. Jeśli dane są błędne albo publikacja się nie uda, utwór i jego pliki są usuwane.

Utwory dodane wcześniej, które nie są jeszcze NFT, zamienia skrypt:

```bash
npm run songs:nft -- --price 19 --copies 100          # podgląd, nic nie zapisuje
npm run songs:nft -- --price 19 --copies 100 --apply  # publikacja
```

W trybie blockchain dodaj `--price-eth 0.002`.

## Going live on Base (mainnet)

Until the chain settings are set, the app runs in **test mode**: copies are recorded in
the database only. Going live means: deploy the contract, give the server its chain
settings, move the test-mode copies on chain (`npm run nft:go-live`), redeploy.

**Do it on Base Sepolia (testnet) first**, end to end, with free test ETH. Then repeat on
Base mainnet. Real money is involved from step 2 on.

1. **RPC endpoint** – create a free app at Alchemy, Infura or QuickNode for *Base Mainnet*
   (and *Base Sepolia* for the rehearsal). Copy its HTTPS URL.
2. **Two wallets** – run `node scripts/new-wallet.mjs deployer` and
   `node scripts/new-wallet.mjs backend`. Keys appear only in your terminal.
   - *deployer*: deploys the contract and holds admin rights. Afterwards move it to a
     hardware wallet / multisig (Safe) or keep the key offline.
   - *backend*: the server's wallet. It creates releases, mints copies and
     empties old in-app wallets. Keep ~0.01–0.02 ETH on it on Base and top it up.
   - *treasury*: where the platform's 10% / 2.5% fees go – use an address you control
     (e.g. your MetaMask or a Safe). Defaults to the deployer.
   Send ETH on **Base** (not Ethereum mainnet) to deployer (~0.005 ETH) and backend.
3. **Deploy** – in `contracts/.env` set `NETWORK=base`, `CONFIRM_MAINNET=yes`,
   `BASE_RPC=<url>`, `DEPLOYER_KEY`, `TREASURY`, `BACKEND_SIGNER=<backend address>`, then
   `npm run contract:deploy`. It prints the `NFT_*` lines.
4. **Server settings** (local `.env` and Vercel → Settings → Environment Variables):
   `NFT_CHAIN=base`, `NFT_RPC_URL`, `NFT_CONTRACT_ADDRESS`, `NFT_BACKEND_PRIVATE_KEY`,
   `WALLET_ENCRYPTION_KEY` (64 hex chars, e.g. `openssl rand -hex 32`; **back it up** –
   losing it loses whatever is still in old in-app wallets), `APP_BASE_URL=https://<your domain>`,
   `NFT_DEMO_PURCHASES=false`. For card payments in zł also `STRIPE_SECRET_KEY` and
   `STRIPE_WEBHOOK_SECRET` (live keys); without Stripe, copies can only be bought with ETH.
5. **Move the test-mode copies** – every artist and copy owner must set up their Privy wallet in the app
   first (the dry run lists who is missing). Then `npm run nft:go-live -- --pln-per-eth <zł per 1 ETH>`
   shows the plan and a gas estimate; add `--apply` to do it. Every release is created on
   chain with the same price/copies/royalty (ETH price = zł price ÷ rate), each copy is
   minted to its owner's Privy wallet, open resale offers return to the
   seller. It can be re-run safely.
6. **Redeploy on Vercel** and check: buy a copy with ETH, transfer it, list it for resale, look the
   token up on basescan.org.

Before real money: the contract is tested but **not audited**; get a review, move the
admin role off a plain key, and check the legal side of the wallets.

## Privy wallets

1. Create an app at https://dashboard.privy.io and enable **Email** as a login method.
2. Under Configuration > App settings > Domains, allow the website (`https://…`) and, for local work, `http://localhost:3003`.
3. Set `PRIVY_APP_ID` (public) in `.env` and on Vercel, then restart or redeploy. The App Secret is not used.
4. Optional: Privy can pay users' network fees. In the dashboard turn on **Sponsor gas fees**, pick the chain, allow
   transactions from the client, then set `PRIVY_SPONSOR_GAS=true`. Without it each user needs a little ETH.

### Fill my wallet

The wallet menu opens Privy's card window (Stripe preferred). In the Privy dashboard, **Funding** page, turn on
**card onramps**. Stripe sells USDC on Base, not ETH, so the menu then offers "Change USDC to ETH" (a Privy swap). That
swap costs a network fee: without `PRIVY_SPONSOR_GAS=true` a wallet with no ETH can't do it. On Base Sepolia the window
runs in the provider's sandbox: nothing is charged or delivered.

Users sign in to Privy with an emailed code, using the same email as their SC22 account. A development and a
production Privy app give the same person different wallets, so use one app for one database.
