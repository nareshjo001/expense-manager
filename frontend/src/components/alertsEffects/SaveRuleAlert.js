import React from 'react';
import { useSaveMerchantRuleMutation } from '../../hooks/mutations/useSaveMerchantRuleMutation';
import { merchantRuleSaveSuccessToast, merchantRuleSaveErrorToast } from './toastMessages';
import '../landingPage/LandingPage.css';
import { useModalA11y } from '../hooks/useModalA11y';

const SaveRuleAlert = ({ merchantName, category, onClose }) => {
    const dialogRef = React.useRef(null);
    const { mutate, isPending: isSaving } = useSaveMerchantRuleMutation();
    useModalA11y(dialogRef, onClose, !isSaving);

    const onConfirm = () => {
        if (isSaving) return;
        mutate({ merchantName, category }, {
            onSuccess: () => {
                merchantRuleSaveSuccessToast();
                onClose();
            },
            onError: (error) => {
                merchantRuleSaveErrorToast(error.response?.data);
                onClose();
            },
        });
    };

    return (
        <div className="modal-overlay">
            <div
                className="modal"
                role="dialog"
                aria-modal="true"
                aria-labelledby="save-rule-alert-message"
                ref={dialogRef}
                tabIndex={-1}
            >
                <p id="save-rule-alert-message">
                    Remember that <strong>{merchantName}</strong> is always <strong>{category}</strong>?
                </p>

                <div className="modal-buttons">
                    <button onClick={onClose} disabled={isSaving}>No thanks</button>
                    <button onClick={onConfirm} disabled={isSaving}>
                        {isSaving ? 'Saving…' : 'Save rule'}
                    </button>
                </div>
            </div>
        </div>
    );
}

export default SaveRuleAlert;
