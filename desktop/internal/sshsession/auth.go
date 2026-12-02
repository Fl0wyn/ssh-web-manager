// Port de lib/ssh-auth.ts : authentification par clé privée (avec retry de
// passphrase) ou par mot de passe, avec support keyboard-interactive côté
// serveur. Les deux chemins passent par un prompt bloquant (Prompter) qui
// correspond au message WebSocket "keyboard-interactive-prompt" du protocole
// JS d'origine.
package sshsession

import (
	"fmt"
	"os"
	"strings"
	"time"

	"golang.org/x/crypto/ssh"

	"sshwm/internal/sshconfig"
)

const (
	connectTimeout        = 15 * time.Second
	maxPassphraseAttempts = 3
)

// KeyboardInteractivePrompt correspond à KeyboardInteractivePrompt en TS.
type KeyboardInteractivePrompt struct {
	Prompt string `json:"prompt"`
	Echo   bool   `json:"echo"`
}

// Prompter demande une réponse interactive au client (passphrase ou
// authentification keyboard-interactive côté serveur) et bloque jusqu'à la
// réponse. Retourne nil si la session a été fermée pendant l'attente.
type Prompter func(name, instructions string, prompts []KeyboardInteractivePrompt) []string

// PasswordCredentials correspond à PasswordCredentials en TS (connexions
// SFTP ponctuelles/enregistrées, hors ~/.ssh/config).
type PasswordCredentials struct {
	Host     string
	Port     int
	User     string
	Password string
}

func dialAddr(hostname string, port int) string {
	return fmt.Sprintf("%s:%d", hostname, port)
}

// ConnectWithPassword authentifie par mot de passe direct (pas de
// ~/.ssh/config ni de clé privée).
func ConnectWithPassword(creds PasswordCredentials) (*ssh.Client, error) {
	config := &ssh.ClientConfig{
		User: creds.User,
		Auth: []ssh.AuthMethod{
			ssh.Password(creds.Password),
			ssh.KeyboardInteractive(func(name, instruction string, questions []string, echos []bool) ([]string, error) {
				answers := make([]string, len(questions))
				for i := range questions {
					answers[i] = creds.Password
				}
				return answers, nil
			}),
		},
		// Parité avec ssh2 ici : aucun hostVerifier n'est configuré côté JS,
		// donc toute clé d'hôte est acceptée.
		HostKeyCallback: ssh.InsecureIgnoreHostKey(),
		Timeout:         connectTimeout,
	}

	return ssh.Dial("tcp", dialAddr(creds.Host, creds.Port), config)
}

type keyLoadResult struct {
	signer         ssh.Signer
	needsPassphrase bool
	file           string
}

func tryLoadKey(identityFiles []string, passphrase string) (*keyLoadResult, error) {
	for _, file := range identityFiles {
		data, err := os.ReadFile(file)
		if err != nil {
			continue
		}

		var signer ssh.Signer
		if passphrase == "" {
			signer, err = ssh.ParsePrivateKey(data)
		} else {
			signer, err = ssh.ParsePrivateKeyWithPassphrase(data, []byte(passphrase))
		}

		if err == nil {
			return &keyLoadResult{signer: signer}, nil
		}

		if isPassphraseError(err) {
			return &keyLoadResult{needsPassphrase: true, file: file}, nil
		}
		// Clé illisible pour une autre raison : on tente la suivante.
	}
	return nil, nil
}

func isPassphraseError(err error) bool {
	if _, ok := err.(*ssh.PassphraseMissingError); ok {
		return true
	}
	// Une passphrase erronée ressort typiquement comme une erreur de
	// déchiffrement générique plutôt que PassphraseMissingError.
	msg := strings.ToLower(err.Error())
	return strings.Contains(msg, "passphrase") || strings.Contains(msg, "decrypt")
}

// ConnectAuthenticated résout l'alias dans ~/.ssh/config, charge la clé
// privée (avec retry de passphrase via prompt), puis connecte. prompt est
// appelé de façon synchrone et bloquante ; renvoyer nil annule la tentative.
func ConnectAuthenticated(alias string, prompt Prompter) (*ssh.Client, *sshconfig.ResolvedHost, error) {
	host, err := sshconfig.ResolveHost(alias)
	if err != nil {
		return nil, nil, err
	}
	if host == nil {
		return nil, nil, fmt.Errorf("Aucun host %q trouve dans ~/.ssh/config.", alias)
	}

	if len(host.IdentityFiles) == 0 {
		return nil, host, fmt.Errorf("Aucune IdentityFile configuree pour %q.", alias)
	}

	missing := 0
	for _, f := range host.IdentityFiles {
		if _, err := os.Stat(f); err != nil {
			missing++
		}
	}
	if missing == len(host.IdentityFiles) {
		return nil, host, fmt.Errorf("Cle privee introuvable: %s", strings.Join(host.IdentityFiles, ", "))
	}

	passphrase := ""
	attempts := 0
	var signer ssh.Signer

	for {
		result, err := tryLoadKey(host.IdentityFiles, passphrase)
		if err != nil {
			return nil, host, err
		}
		if result == nil {
			return nil, host, fmt.Errorf("Impossible de charger une cle privee valide pour %q.", alias)
		}
		if !result.needsPassphrase {
			signer = result.signer
			break
		}

		attempts++
		if attempts > maxPassphraseAttempts {
			return nil, host, fmt.Errorf("Nombre maximal de tentatives de passphrase atteint.")
		}

		responses := prompt("passphrase", "", []KeyboardInteractivePrompt{
			{Prompt: fmt.Sprintf("Passphrase pour %s: ", result.file), Echo: false},
		})
		if responses == nil {
			return nil, host, fmt.Errorf("Authentification annulee.")
		}
		passphrase = responses[0]
	}

	config := &ssh.ClientConfig{
		User: host.User,
		Auth: []ssh.AuthMethod{
			ssh.PublicKeys(signer),
			ssh.KeyboardInteractive(func(name, instruction string, questions []string, echos []bool) ([]string, error) {
				prompts := make([]KeyboardInteractivePrompt, len(questions))
				for i, q := range questions {
					echo := true
					if i < len(echos) {
						echo = echos[i]
					}
					prompts[i] = KeyboardInteractivePrompt{Prompt: q, Echo: echo}
				}
				responses := prompt(name, instruction, prompts)
				if responses == nil {
					return nil, fmt.Errorf("authentification annulee")
				}
				return responses, nil
			}),
		},
		HostKeyCallback: ssh.InsecureIgnoreHostKey(),
		Timeout:         connectTimeout,
	}

	client, err := ssh.Dial("tcp", dialAddr(host.Hostname, host.Port), config)
	if err != nil {
		return nil, host, err
	}
	return client, host, nil
}
