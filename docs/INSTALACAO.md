# LAR. — Guia de instalação e publicação

Este guia leva a aplicação do código até um endereço próprio na internet, instalada no iPhone e partilhada com o Vitor.
São precisos cerca de **30–45 minutos**. Não é preciso saber programar: basta copiar e colar.

> Nada disto depende do Claude. Depois de concluído, a aplicação funciona sozinha: o código é seu (GitHub),
> a base de dados é sua (Supabase), o alojamento é seu (Vercel) e a chave de leitura de faturas é sua (Anthropic).

---

## 0. O que vai precisar

| Conta | Para quê | Custo |
|---|---|---|
| GitHub (já tem: `vitort2t/repo-ex`) | Guardar o código | Grátis |
| [Supabase](https://supabase.com) | Base de dados, contas, ficheiros, sincronização | Grátis (plano Free) |
| [Vercel](https://vercel.com) | Publicar a aplicação num endereço próprio | Grátis (plano Hobby) |
| [Anthropic Console](https://console.anthropic.com) | *Opcional:* leitura de faturas com IA | Pago por utilização — **não é necessário** (há leitura gratuita no telemóvel) |

**Tudo funciona a custo zero**: a leitura de faturas por fotografia e as notificações no telemóvel são gratuitas. A chave da Anthropic é só uma opção futura.

---

## 1. Criar o projeto Supabase

1. Entre em <https://supabase.com/dashboard> → **New project**.
2. Nome: `lar`. Região: **West EU (Ireland)** ou **Central EU (Frankfurt)** — fica perto de Portugal.
3. Defina uma *Database password* forte e **guarde-a** num gestor de palavras-passe.
4. Aguarde 1–2 minutos até o projeto ficar pronto.

## 2. Criar as tabelas (base de dados)

**Opção A — sem instalar nada (recomendada):**

1. No Supabase, abra **SQL Editor** → **New query**.
2. Copie o conteúdo de `supabase/migrations/20261123000001_schema.sql`, cole e carregue em **Run**.
3. Repita, **por esta ordem**, para:
   - `supabase/migrations/20261123000002_logic.sql`
   - `supabase/migrations/20261123000003_security.sql`
   - `supabase/migrations/20261124000001_finance.sql` (módulo financeiro)
   - `supabase/migrations/20261129000001_push_local_receipts.sql` (notificações e leitura de faturas no telemóvel)
4. Cada execução deve terminar com "Success. No rows returned".

**Opção B — com a linha de comandos do Supabase:**

```bash
npm install -g supabase
supabase login
supabase link --project-ref <REF_DO_PROJETO>     # o REF está no URL do painel
supabase db push
```

O que fica criado: todas as tabelas (inventário e finanças), as regras de segurança (RLS) que isolam cada casa, as funções que atualizam
o stock de forma transacional, os baldes privados de ficheiros (`receipts`, `product-photos` e `finance-docs`) e a
sincronização em tempo real.

## 3. Configurar a autenticação

No Supabase → **Authentication**:

1. **Sign In / Providers → Email**: ativo. Mantenha **Confirm email** ligado (recomendado).
2. **URL Configuration**:
   - *Site URL*: o endereço final da aplicação (ex.: `https://lar-casa.vercel.app`). Pode voltar aqui depois do passo 6.
   - *Redirect URLs*: adicione `https://lar-casa.vercel.app/**` e, para testes locais, `http://localhost:5173/**`.
3. (Opcional) **Emails → Templates**: traduza os e-mails de confirmação e recuperação para português.
4. Nota: o envio de e-mails incluído no Supabase tem um limite baixo por hora. Para duas pessoas chega;
   se precisar de mais, configure um SMTP próprio em **Authentication → Emails → SMTP Settings**.

## 4. Obter as chaves públicas

No Supabase → **Project Settings → API** (ou **Data API**), copie:

- **Project URL** → será `VITE_SUPABASE_URL`
- **anon / public key** (ou *publishable key*) → será `VITE_SUPABASE_ANON_KEY`

Estas duas chaves são públicas por natureza (vão para o browser); os dados estão protegidos pelas regras RLS.
**Nunca** use a `service_role` key no frontend nem a coloque no Vercel.

## 5. Leitura de faturas

**Por omissão é gratuita e não precisa de configuração:** ao fotografar um talão, o telemóvel lê o **código QR** da fatura
(NIF da loja, data, total e ATCUD — dados oficiais e exatos) e o **texto do talão** (OCR em português, no próprio telemóvel)
para sugerir os artigos. Tudo aparece na página de revisão para confirmar ou corrigir. A fotografia não é enviada a nenhum serviço
para ser lida; só são descarregados uma vez os ficheiros do leitor de texto (cerca de 10 MB, ficam guardados).

Dicas para melhores resultados: talão inteiro, direito, com boa luz, sem dobras e com o código QR visível.
Em modo gratuito, faturas em PDF ficam anexadas e os dados escrevem-se à mão (ou fotografe o talão).

### 5.1 (Opcional, pago por utilização) Leitura com IA no servidor

Mais precisa em talões difíceis e lê PDFs. Só se um dia quiserem: no Vercel defina `VITE_RECEIPT_READER=ai` e configure:

1. Em <https://console.anthropic.com> crie uma conta, adicione um método de pagamento e crie uma **API key**.
   Defina um limite mensal de gastos (ex.: 5 €) em *Billing → Limits*.
2. Instale a linha de comandos do Supabase (ver 2B) e, na pasta do projeto:

```bash
supabase link --project-ref <REF_DO_PROJETO>
supabase secrets set ANTHROPIC_API_KEY=sk-ant-...            # a sua chave — fica só no servidor
supabase secrets set ALLOWED_ORIGINS=https://lar-casa.vercel.app
# opcional: escolher outro modelo (por omissão: claude-opus-5-5)
# supabase secrets set RECEIPT_AI_MODEL=claude-haiku-5-5
supabase functions deploy parse-receipt
supabase functions deploy parse-statement      # leitura de extratos bancários em PDF
```

Os extratos em **CSV** são lidos no próprio telemóvel e não precisam desta chave.

A chave fica guardada nos segredos da Edge Function e nunca chega ao telemóvel.
Para mudar de fornecedor de IA no futuro, basta implementar outro `ReceiptParser` em
`supabase/functions/parse-receipt/parser.ts` e definir `RECEIPT_AI_PROVIDER`.

## 5.2 Notificações no telemóvel (gratuitas)

Avisos de stock em falta, validades, orçamento e pagamentos a vencer chegam ao telemóvel mesmo com a app fechada.
No iPhone exigem **iOS 16.4 ou superior** e o LAR. **adicionado ao ecrã principal** (passo 8).

1. Num computador com Node.js, gere as chaves (uma única vez):
   ```bash
   npx web-push generate-vapid-keys
   ```
   Fica com uma *Public Key* e uma *Private Key*. Invente também um segredo longo (ex.: 40 letras e números ao acaso).
2. Guarde as chaves no servidor e publique a função de envio:
   ```bash
   supabase secrets set VAPID_PUBLIC_KEY=<Public Key> VAPID_PRIVATE_KEY=<Private Key> \
     VAPID_SUBJECT=https://lar-casa.vercel.app PUSH_SECRET=<segredo>
   supabase functions deploy send-push --no-verify-jwt
   ```
   (`--no-verify-jwt` porque quem chama esta função é a base de dados, autenticada pelo segredo.)
3. No Supabase › **Database › Extensions**, confirme que **pg_net** está ativa. Depois, no **SQL Editor**:
   ```sql
   insert into private.app_config(key, value) values
     ('push_function_url', 'https://<REF_DO_PROJETO>.supabase.co/functions/v1/send-push'),
     ('push_secret', '<o mesmo segredo>')
   on conflict (key) do update set value = excluded.value;
   ```
4. No Vercel, acrescente a variável `VITE_VAPID_PUBLIC_KEY` = *Public Key* e volte a publicar (**Deployments › Redeploy**).
5. Em cada telemóvel: abra o LAR. **a partir do ícone do ecrã principal** › **Mais › A minha conta › Ativar notificações** › Permitir.

A chave privada e o segredo ficam só no servidor; a chave pública não é secreta.

## 6. Publicar no Vercel

1. Entre em <https://vercel.com> com a conta do GitHub → **Add New… → Project** → importe `vitort2t/repo-ex`.
2. **Root Directory**: `app`. Framework: **Vite** (detetado automaticamente).
3. **Environment Variables**:
   - `VITE_SUPABASE_URL` = Project URL do passo 4
   - `VITE_SUPABASE_ANON_KEY` = anon key do passo 4
   - `VITE_VAPID_PUBLIC_KEY` = chave pública das notificações (passo 5.2; pode acrescentar depois)
4. **Deploy**. Em ~1 minuto recebe um endereço do tipo `https://lar-casa.vercel.app`.
5. Para o **link definitivo**: em *Settings → Domains* pode mudar o nome do subdomínio `.vercel.app` (grátis)
   ou ligar um domínio próprio (ex.: `casaemstock.pt`, ~10–15 €/ano no registador).
6. Volte ao passo 3 e confirme que *Site URL* e *Redirect URLs* usam este endereço final.

Atualizações futuras: cada alteração enviada para o ramo principal do GitHub é publicada automaticamente.
Os dados estão no Supabase, por isso **atualizar a aplicação nunca apaga dados**.

## 7. Criar a sua conta e a casa

1. Abra o endereço no iPhone, em **Safari**.
2. **Criar conta** → nome, e-mail e palavra-passe → confirme o e-mail recebido.
3. Ao entrar, crie a casa **"A Nossa Casa"**. As categorias e localizações base são criadas automaticamente.

## 8. Instalar no ecrã inicial do iPhone

1. No Safari, com a aplicação aberta, toque em **Partilhar** (quadrado com seta).
2. **Adicionar ao ecrã principal** → **Adicionar**.
3. Abra a partir do ícone "LAR.": abre em ecrã inteiro, como uma aplicação normal, e mantém a sessão.

No Android (Chrome): menu ⋮ → **Instalar aplicação**. No computador (Chrome/Edge): ícone de instalar na barra de endereço.

## 9. Configurar as finanças (5 minutos)

1. **Finanças › As nossas contas**: crie a conta de cada um, a conta conjunta (se existir), o numerário, as poupanças e os cartões de crédito, com o saldo de hoje.
2. **Finanças › Calendário**: registe as despesas fixas (renda, eletricidade, internet…) e os salários como recorrentes.
3. **Finanças › Orçamento**: defina o orçamento total e os limites (alimentação, transportes, lazer, Heitor…).
4. **Finanças › Os nossos objetivos**: crie, por exemplo, o fundo de emergência.
5. O **Heitor** já existe como beneficiário (sem acesso à app). Registe envios no botão **+ Novo movimento**.
6. As faturas de supermercado confirmadas aparecem automaticamente nas despesas (Alimentação › Supermercado), uma só vez.

## 10. Convidar o Vitor

1. Na aplicação: **Mais → A Nossa Casa → Convidar** → e-mail do Vitor → **Criar convite**.
2. Envie a ligação (WhatsApp, SMS, e-mail) pela folha de partilha do iPhone.
3. O Vitor abre a ligação, cria a conta **com esse mesmo e-mail**, confirma o e-mail e aceita o convite.
4. A partir daí veem os dois o mesmo stock, lista, faturas e relatórios, com sincronização em tempo real.

O convite é válido 14 dias e só funciona com o e-mail indicado.

---

## Desenvolvimento local (opcional)

```bash
cd app
cp .env.example .env.local      # preencher com as chaves do passo 4
npm install
npm run dev                     # http://localhost:5173
npm test                        # testes unitários
```

Testes da base de dados (precisa de PostgreSQL 15+ local):

```bash
PGHOST=/var/run/postgresql PGPORT=5432 supabase/tests/run.sh
```

## Cópias de segurança e recuperação

- **Mais → Exportar dados → Exportar tudo (Excel)** gera uma cópia completa legível (inventário, movimentos, compras, artigos).
- No plano Free do Supabase não há cópias automáticas diárias com restauro; no plano Pro (25 $/mês) existem.
  Em alternativa gratuita: `supabase db dump -f backup.sql` periodicamente.
- Nada é apagado de forma destrutiva pela aplicação: produtos arquivam-se, compras anulam-se (ficam no histórico),
  faturas originais não podem ser apagadas pela app, e todas as operações importantes ficam no registo de auditoria (`audit_log`).
- Atenção: projetos Free do Supabase **pausam após 7 dias sem utilização**. Com uso diário isto não acontece;
  se acontecer, basta reativar no painel (os dados mantêm-se).
