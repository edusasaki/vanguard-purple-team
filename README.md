# Vanguard Purple Team

Simulador individual de ataque e defesa para dois jogadores. Um joga como Vermelho e o outro como Azul.

## Executar

Instale as dependências com npm install e inicie com npm start. Abra http://localhost:3000.

Use duas sessões independentes de navegador para testar os dois jogadores. Cada jogador informa seu nome e entra na mesma sala pelo código ou convite.

## Lobby e rodadas

O organizador define cenário, dificuldade, duração da preparação e do ataque, uma ou duas rodadas, modo guiado, criptografia e movimentação da bandeira.

Cada jogador escolhe Vermelho, Azul ou Aleatório. Se ambos aceitarem Aleatório, o servidor sorteia os papéis. Se apenas um aceitar, recebe o papel disponível. Os dois confirmam que estão prontos e o organizador inicia a preparação.

A preparação dura de 30 segundos a 30 minutos. O ataque dura de 1 a 60 minutos. Os padrões são 5 e 15 minutos. Na segunda rodada os papéis são invertidos. Configurações e escolhas alteradas cancelam as confirmações.

## Bandeira

Na visão geral do Azul, configure um segredo de 8 a 128 caracteres, o arquivo, as permissões e a criptografia opcional. O segredo não pode começar ou terminar com espaços. O campo pode ficar vazio para manter o segredo gerado.

Os caminhos permitidos pertencem ao sistema virtual: /home, /root, /var/www/html e /var/backups. Arquivos dentro de /root exigem acesso de administrador. A chave de um arquivo criptografado fica em /root/.flag-key.

Durante o ataque, o segredo fica fixo. A movimentação, quando habilitada no lobby, permite dois movimentos com intervalo de 60 segundos. Um segredo já obtido continua válido após mover o arquivo.

O Vermelho explora com ls, cd, find e cat, usa decrypt CAMINHO CHAVE se necessário e envia submit-flag SEGREDO. A comparação diferencia maiúsculas e minúsculas. O segredo muda entre rodadas.

## Ataques e defesas

As técnicas disponíveis dependem das vulnerabilidades do cenário. O comando scan 192.168.1.100 mostra os serviços e as técnicas conhecidas. O modo guiado oferece o próximo comando, mantendo a execução sob controle do jogador.

Uma correção bloqueia novas explorações da falha correspondente. Sessões existentes precisam ser encerradas separadamente. Restaurar o ambiente preserva a bandeira, as correções e as evidências.

Uma persistência instalada recupera o acesso básico 15 segundos após o encerramento da sessão. Remover a persistência ou restaurar o ambiente impede essa recuperação.

Cada objetivo concede sua recompensa uma vez por rodada. Capturar ou defender a bandeira até o término vale 3 pontos. O servidor web indisponível por 60 segundos recebe uma penalidade de 1 ponto na rodada.

## Relatórios

O relatório reúne eventos e resultados por rodada, identidade dos jogadores, papéis e explicações vinculadas a evidências. Defesas aplicadas e validadas são identificadas separadamente. As exportações TXT e JSON usam o mesmo conteúdo.

Os arquivos em data preservam o histórico e as explicações. Após reiniciar o servidor, uma partida ativa é encerrada como interrompida e seu relatório continua acessível à sessão original. MATCH_DATA_DIR permite escolher outro diretório.

## Verificação

Execute npm test. Os testes verificam regras do lobby, autorização, fases, bandeira, permissões, correções, pontuação, duas rodadas, histórico e recuperação. Não há dependências novas de produção.

