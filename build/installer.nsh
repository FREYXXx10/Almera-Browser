; ALM Browser : installation toujours silencieuse.
; Les mises a jour automatiques passent deja /S ; ceci couvre aussi
; un double-clic manuel sur l'installeur : aucune fenetre.
!macro customInit
  SetSilent silent
!macroend

; Apres une installation manuelle (pas une mise a jour --updated), on lance
; l'app : le mode silencieux saute sinon l'ecran final "executer ALM Browser".
!macro customInstall
  ${ifNot} ${isUpdated}
    ${StdUtils.ExecShellAsUser} $0 "$launchLink" "open" ""
  ${endif}
!macroend
