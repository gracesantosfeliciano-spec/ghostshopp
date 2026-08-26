# GHOSTSHOP — loja hacker + VexoPay + área do cliente

Loja de **produtos digitais** com estética hacker, pagamentos **PIX via VexoPay**,
contas de cliente e painel admin. **Zero dependências de npm** — só Node 18+.

## Arquivos

| Arquivo | O que é |
|---|---|
| `index.html` | A loja inteira (vitrine + admin + área do cliente) |
| `server.js` | Servidor: contas, pedidos, VexoPay, webhook (Node puro) |
| `data/db.json` | Cria sozinho: usuários e pedidos |

## Rodando

```bash
node server.js
# abra http://localhost:3000
```

Sem as chaves da VexoPay a loja roda em **modo demo**: o checkout mostra um PIX
falso e um botão "SIMULAR PAGAMENTO" que confirma como se fosse o webhook.
Perfeito para testar o fluxo inteiro.

## Ativando a VexoPay de verdade

1. Crie sua conta em **vexopay.com.br** e gere suas **API Keys** (painel da Vexo).
2. Suba o servidor com as chaves:
   ```bash
   VEXO_CI=sua_chave_ci VEXO_CS=sua_chave_cs node server.js
   ```
   Opcional: `VEXO_BASE`, `VEXO_PIX_PATH`, `ADMIN_PIN`, `PORT`.
3. No painel da VexoPay, aponte o **webhook** para:
   ```
   https://SEUDOMINIO/api/webhook/vexo
   ```
4. Faça um PIX de teste. **O console do servidor loga o payload real do webhook**
   — confira e, se algum nome de campo for diferente, ajuste nos dois pontos
   marcados no `server.js` (função `vexoCreatePix` + rota `/api/webhook/vexo`).
   A doc técnica oficial fica disponível na sua conta / Discord da Vexo.

## Como as "mensagens" aparecem (fluxo do cliente)

```
cliente escolhe produtos
        ↓
transemitir pedido  (precisa estar logado)
        ↓
servidor cria o pedido + cobra na VexoPay (1 chamada)
        ↓
loja mostra tela de PAGAMENTO: QR Code + copia-e-cola + "aguardando..."
        ↓
cliente paga no app do banco
        ↓
WEBHOOK da VexoPay bate em /api/webhook/vexo  →  pedido vira PAGO
        ↓
a tela de pagamento atualiza sozinha (poll a cada 3s) → "PAGAMENTO CONFIRMADO"
        ↓
os links de acesso [ ACESSO ] aparecem em MINHAS COMPRAS
```

O status da seção **MINHAS COMPRAS** também atualiza sozinho a cada 8s.
Se o cliente fechar a página, ela é recuperada: ao logar de novo, o pedido
pendente volta na tela de pagamento com status ao vivo.

## Como funciona o login do cliente

- **Criar conta**: apelido + e-mail + senha (mínimo 4)
- Senha salva com **scrypt + salt** (nunca em texto puro)
- Sessão em cookie `HttpOnly` (30 dias) — o cliente não vê nem copia o token
- A conta guarda: pedidos, status e **links de acesso** (aparecem só após o pagamento)
- Tudo isso responde a: `POST /api/register`, `POST /api/login`, `POST /api/logout`,
  `GET /api/me`, `GET /api/mine`

## Admin

**Admin da loja (vitrine):** link `ADMIN` no rodapé ou URL `#admin` — PIN padrão
`ghost` (troque em CONFIG). Produtos, identidade da loja e pedidos salvos no
navegador (modo demo).

**Admin do servidor:**
```
GET /api/admin/orders
```
- Com `ADMIN_PIN` definido: envie o header `X-Admin-Pin: seupin` (a aba PEDIDOS
  do admin tem um campo para isso).
- Sem `ADMIN_PIN`: aberto — **só para desenvolvimento**.

## Publicar na internet

O webhook da VexoPay precisa de **HTTPS público**. Opções:

1. **VPS própria** (a mais indicada): suba a pasta, use um processo manager
   (pm2/systemd) e um domínio com Let's Encrypt.
2. **Render / Railway / Fly.io**: aponte para `server.js`, configure as env vars,
   adicione o webhook com a URL do serviço.

Depois de no ar, troque as URLs do webhook no painel da Vexo e pronto.

## Notas honestas (leia antes de vender)

- **Vitrine/catalogo no navegador**: os produtos são editados no admin do
  cliente (localStorage). Para produção séria, mova o catálogo para o
  `server.js` — assim o valor cobrado vem sempre do seu servidor, nunca do
  navegador do comprador.
- O valor do checkout hoje é calculado pelo servidor a partir dos itens que o
  navegador envia — ok para começar, frágil para volume.
- **Não venda espionagem/monitoramento de terceiros.** Invasão de conta é crime
  (Lei Carolina Dieckmann + LGPD). O FAQ da loja já deixa isso claro — mantenha.
- A VexoPay aceita PIX e cripto; cartão depende do que a sua conta liberar.
